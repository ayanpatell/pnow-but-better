const Deck = require('./Deck');
const Player = require('./Player');
const { evaluateWinners } = require('../pokerLogic');

function generateShortId() {
    return Math.random().toString(36).substring(2, 10);
}

class Game {
    constructor(hostId, stateChangeCallback) {
        this.id = generateShortId();
        this.hostId = hostId;
        this.players = new Map(); // socketId -> Player
        this.spectators = new Set();
        this.seatRequests = new Map();
        this.onStateChange = stateChangeCallback; // callback to emit websockets

        this.state = 'WAITING';
        this.pot = 0;
        this.board = [];
        this.deck = null;
        this.dealerIndex = 0;
        this.currentPlayerIndex = -1;
        this.currentBet = 0;
        this.lastRaiseAmount = 0; // Track the size of the last raise for minRaise validation

        // Phase 6 Flow Controls & Rules
        this.isPaused = false;
        this.stopNextHand = false;

        // Game Settings
        this.smallBlind = 1;
        this.bigBlind = 2;
        this.tableAnte = 0;

        // Turn Timer
        this.turnTimerDuration = 30; // seconds per turn
        this._turnTimer = null;       // internal setTimeout handle
        this._turnTimerStarted = 0;   // timestamp of when current timer started

        // BB option tracking
        this.bbPlayerSocketId = null; // Socket ID of BB player for current hand
        this.bbHasActed = true;       // True = BB has had their voluntary turn. Starts true (no game).
    }

    addSpectator(socketId) {
        this.spectators.add(socketId);
    }

    removePlayer(socketId) {
        const player = this.players.get(socketId);
        if (player) {
            // If a hand is active, force fold them so they don't stall the engine
            if (this.state !== 'WAITING' && this.state !== 'SHOWDOWN' && !player.folded) {
                player.fold();

                // If it was their turn, advance the turn
                const activePlayers = this.getActivePlayers();
                if (this.currentPlayerIndex !== -1 && activePlayers[this.currentPlayerIndex]?.socketId === socketId) {
                    this.currentPlayerIndex = this.getNextActivePlayerIndex(this.currentPlayerIndex);
                }
                this.checkAdvanceState();
            }
        }

        this.players.delete(socketId);
        this.spectators.delete(socketId);
        // Clean up seat requests for this socket
        for (const [reqId, req] of this.seatRequests.entries()) {
            if (req.socketId === socketId) {
                this.seatRequests.delete(reqId);
            }
        }
        if (this.onStateChange) this.onStateChange();
    }

    requestSeat(socketId, name, buyIn, seatIndex) {
        if (seatIndex < 0 || seatIndex >= 10) return { error: "Invalid seat index" };
        if (this.players.size >= 10) return { error: "Room is full" };

        for (const req of this.seatRequests.values()) {
            if (req.socketId === socketId) {
                return { error: "You already have a pending seat request." };
            }
        }

        const occupiedSeats = Array.from(this.players.values()).map(p => p.seatIndex);
        if (occupiedSeats.includes(seatIndex)) return { error: "Seat is taken" };

        const requestId = generateShortId();
        const request = { requestId, socketId, name, buyIn: Number(buyIn), seatIndex };
        this.seatRequests.set(requestId, request);

        return { request };
    }

    approveSeat(requestId) {
        const request = this.seatRequests.get(requestId);
        if (!request) return { error: "Request not found" };

        const occupiedSeats = Array.from(this.players.values()).map(p => p.seatIndex);
        if (occupiedSeats.includes(request.seatIndex)) {
            this.seatRequests.delete(requestId);
            return { error: "Seat was taken while pending" };
        }

        const player = new Player(request.socketId, request.name, request.buyIn, request.seatIndex);
        this.players.set(request.socketId, player);
        this.spectators.delete(request.socketId);
        this.seatRequests.delete(requestId);
        return { success: true };
    }

    denySeat(requestId) {
        this.seatRequests.delete(requestId);
    }

    startGame() {
        const activePlayers = this.getActivePlayers();
        if (activePlayers.length < 2) {
            return { error: "Need at least 2 players to start the game." };
        }

        // Pick a random dealer for the very first hand if dealer is 0
        if (this.state === 'WAITING' || this.state === 'SHOWDOWN' || this.state === undefined) {
            this.dealerIndex = Math.floor(Math.random() * activePlayers.length);
        }

        this.startNextHand();
        return { success: true };
    }

    startNextHand() {
        if (this.isPaused || this.stopNextHand) {
            this.state = 'WAITING';
            this.stopNextHand = false; // Reset the single-use stop flag
            if (this.onStateChange) this.onStateChange();
            return;
        }

        const activePlayers = this.getActivePlayers().filter(p => p.stack > 0);
        if (activePlayers.length < 2) {
            this.state = 'WAITING';
            if (this.onStateChange) this.onStateChange();
            return;
        }

        this.state = 'PRE_FLOP';
        this.deck = new Deck();
        this.deck.shuffle();
        this.board = [];
        this.pot = 0;
        this.currentBet = 0;
        this.lastRaiseAmount = this.bigBlind; // Default min raise is a big blind

        // Robust Dealer Button Rotation: advance dealer to the NEXT player with chips
        // getNextActivePlayerIndex starts searching from currentIndex+1, so we pass
        // the current dealerIndex and it will return the next eligible player.
        // This correctly wraps around the table.
        const prevDealerIndex = this.dealerIndex;
        this.dealerIndex = this.getNextActivePlayerIndex(this.dealerIndex, true);
        // If only one player has chips, dealerIndex won't change — that's correct (HU game)

        // STEP 1: Reset ALL players for new hand FIRST so invested starts at 0
        // CRITICAL: Must include zero-stack players too — they carry stale .invested from previous hand
        // which would corrupt the distributePot side pot math
        for (const player of this.players.values()) {
            player.resetForNewHand();
        }

        // STEP 2: Collect Antes (Dead Money) — AFTER reset so invested tracks correctly
        if (this.tableAnte > 0) {
            for (const player of activePlayers) {
                if (player.stack > 0) {
                    const anteAmount = Math.min(player.stack, this.tableAnte);
                    player.stack -= anteAmount;
                    this.pot += anteAmount;
                    player.invested += anteAmount; // Track for side pots calculation
                    player.bet += anteAmount; // Also track in bet so blinds compare correctly
                    if (player.stack === 0) player.isAllIn = true;
                }
            }
        }

        // STEP 3: Deal hole cards (only to players with chips)
        for (const player of activePlayers) {
            if (!player.isAllIn) {
                player.holeCards = [this.deck.deal(), this.deck.deal()];
            } else {
                // All-in from antes still get cards
                player.holeCards = [this.deck.deal(), this.deck.deal()];
            }
        }

        // STEP 4: Post blinds (reset bet for antes tracking before posting)
        // We must reset the 'bet' from antes before posting blinds OR treat it cumulatively
        // The correct approach: reset bet to 0 BEFORE blinds, carry invested from antes
        for (const player of activePlayers) {
            player.bet = 0; // reset round bet — invested is still tracking the antes
        }

        const sbIndex = this.getNextActivePlayerIndex(this.dealerIndex, true);
        const bbIndex = this.getNextActivePlayerIndex(sbIndex, true);

        // Use getActivePlayers() to index — getNextActivePlayerIndex returns indices into this array
        const allSeatedPlayers = this.getActivePlayers();
        const sbPlayer = allSeatedPlayers[sbIndex];
        const bbPlayer = allSeatedPlayers[bbIndex];

        if (!sbPlayer || !bbPlayer) {
            // Fallback: not enough players — go to WAITING
            this.state = 'WAITING';
            if (this.onStateChange) this.onStateChange();
            return;
        }

        const sbBet = sbPlayer.placeBet(Math.min(sbPlayer.stack, this.smallBlind));
        const bbBet = bbPlayer.placeBet(Math.min(bbPlayer.stack, this.bigBlind));

        this.pot += sbBet + bbBet; // Add to whatever was collected from Antes
        this.currentBet = this.bigBlind;

        // SB/BB have NOT voluntarily acted — reset the flag set by placeBet
        sbPlayer.actedInRound = false;
        bbPlayer.actedInRound = false;

        this.currentPlayerIndex = this.getNextActivePlayerIndex(bbIndex, false);

        // Track BB for preflop option
        this.bbPlayerSocketId = bbPlayer.socketId;
        this.bbHasActed = false; // BB has not yet voluntarily acted

        if (this.onStateChange) this.onStateChange();
        this.startTurnTimer(); // Start timer for UTG
    }

    updatePlayerStack(targetSocketId, newStack) {
        const player = this.players.get(targetSocketId);
        if (player) {
            player.stack = Number(newStack);
            if (player.stack > 0) {
                player.isAllIn = false;
            }
        }
    }

    getActivePlayers() {
        return Array.from(this.players.values()).sort((a, b) => a.seatIndex - b.seatIndex);
    }

    // requireChips=true means we only search for players who have stack > 0, 
    // even if it's the start of the hand and they haven't folded yet.
    // ignoreFolded=true means we skip folded players (used for active betting rounds)
    getNextActivePlayerIndex(currentIndex, requireChips = false) {
        const players = this.getActivePlayers();
        if (players.length === 0) return -1;

        let nextIndex = (currentIndex + 1) % players.length;
        let loopCount = 0;

        while (loopCount < players.length) {
            const p = players[nextIndex];

            // Check if player is eligible to act or be dealt cards
            const hasChipsRequired = requireChips ? p.stack > 0 || p.isAllIn : true;
            const notFolded = !p.folded;
            // if we are scanning for next to act, skip them if they are all in
            const notAllInAct = !requireChips ? !p.isAllIn : true;

            if (hasChipsRequired && notFolded && notAllInAct && p.stack > 0) {
                return nextIndex;
            }

            nextIndex = (nextIndex + 1) % players.length;
            loopCount++;
        }
        return -1;
    }

    handleAction(socketId, action, amount = 0) {
        // Guard: reject any actions once the hand is over or we're waiting
        if (this.state === 'SHOWDOWN' || this.state === 'WAITING') return;

        const player = this.players.get(socketId);
        if (!player) return;

        player.lastAction = action; // 'fold', 'check', 'call', 'raise', 'bet'
        player.actedInRound = true;

        // Track when the BB player makes their first voluntary action
        if (this.state === 'PRE_FLOP' && player.socketId === this.bbPlayerSocketId) {
            this.bbHasActed = true;
        }

        if (action === 'fold') {
            player.fold();
        } else if (action === 'call' || action === 'check') {
            // Check if player can actually check
            if (action === 'check' && this.currentBet > player.bet && player.stack > 0) {
                return; // Illegal check, ignore
            }
            const toCall = this.currentBet - player.bet;
            this.pot += player.placeBet(toCall);
        } else if (action === 'raise' || action === 'bet') {
            const numAmount = Number(amount);

            // Validate raise amount
            let minRaiseTotal = this.currentBet + this.lastRaiseAmount;
            // First bet of a post-flop round
            if (this.currentBet === 0) {
                minRaiseTotal = this.bigBlind;
            }

            // A player can always go all-in even if it's less than min raise
            const isAllIn = numAmount >= player.stack + player.bet;

            if (numAmount < minRaiseTotal && !isAllIn) {
                return; // Illegal raise amount, ignore
            }

            const additional = numAmount - player.bet;
            const actualBet = player.placeBet(additional);
            this.pot += actualBet;

            // Only update lastRaiseAmount if it was a full raise (not a short all-in)
            if (player.bet > this.currentBet) {
                const raiseTally = player.bet - this.currentBet;
                if (raiseTally >= this.lastRaiseAmount || this.currentBet === 0) {
                    this.lastRaiseAmount = raiseTally;
                }
                this.currentBet = player.bet;
            }
        }

        this.checkAdvanceState();
    }

    checkAdvanceState() {
        const players = this.getActivePlayers();
        const unFolded = players.filter(p => !p.folded);

        // Win by default (everyone else folded)
        if (unFolded.length === 1) {
            this.state = 'SHOWDOWN';
            const winner = unFolded[0];
            winner.stack += this.pot; // They take the entire dead money pot
            this.pot = 0;
            this.currentBet = 0; // Reset for next hand
            this.scheduleNextHand();
            return;
        }

        const playersWithChips = unFolded.filter(p => !p.isAllIn && p.stack > 0);

        // If ALL remaining players are all-in (nobody can act), fast-track to showdown
        // This happens in multi-way all-in situations like 10-way push
        if (playersWithChips.length === 0 && unFolded.length > 1) {
            // Force advance streets until showdown
            players.forEach(p => p.resetForNextRound());
            this.currentBet = 0;
            this.currentPlayerIndex = -1; // nobody to act
            if (this.state === 'PRE_FLOP') {
                this.state = 'FLOP';
                this.board.push(this.deck.deal(), this.deck.deal(), this.deck.deal());
                this.checkAdvanceState(); // Will cascade through TURN → RIVER → SHOWDOWN
            } else if (this.state === 'FLOP') {
                this.state = 'TURN';
                this.board.push(this.deck.deal());
                this.checkAdvanceState();
            } else if (this.state === 'TURN') {
                this.state = 'RIVER';
                this.board.push(this.deck.deal());
                this.checkAdvanceState();
            } else if (this.state === 'RIVER' || this.state === 'SHOWDOWN') {
                this.state = 'SHOWDOWN';
                this.currentPlayerIndex = -1;
                const showdownPlayers = unFolded.filter(p => p.holeCards.length === 2);
                if (showdownPlayers.length > 0) {
                    this.distributePot(showdownPlayers, this.board);
                } else {
                    this.pot = 0;
                }
                this.scheduleNextHand();
            }
            return;
        }

        // Ensure everyone has acted at least once AND their bet matches
        const allMatched = playersWithChips.every(p => p.bet === this.currentBet);
        const allActed = playersWithChips.every(p => p.actedInRound);

        // Preflop exception for Big Blind
        // The BB must get a voluntary action even if everyone just called.
        // We use a dedicated bbHasActed flag that starts false each hand and
        // flips true the moment the BB player submits any action via handleAction.
        let bbException = false;
        if (this.state === 'PRE_FLOP' && this.currentBet === this.bigBlind && !this.bbHasActed) {
            const bbPlayer = this.bbPlayerSocketId ? this.players.get(this.bbPlayerSocketId) : null;
            if (bbPlayer && !bbPlayer.folded && !bbPlayer.isAllIn) {
                bbException = true;
            }
        }

        if (allMatched && allActed && !bbException) {
            players.forEach(p => p.resetForNextRound());
            this.currentBet = 0;
            this.lastRaiseAmount = this.bigBlind; // Reset min raise for the next street
            this.currentPlayerIndex = this.getNextActivePlayerIndex(this.dealerIndex);

            if (this.state === 'PRE_FLOP') {
                this.state = 'FLOP';
                this.board.push(this.deck.deal(), this.deck.deal(), this.deck.deal());
            } else if (this.state === 'FLOP') {
                this.state = 'TURN';
                this.board.push(this.deck.deal());
            } else if (this.state === 'TURN') {
                this.state = 'RIVER';
                this.board.push(this.deck.deal());
            } else if (this.state === 'RIVER' || this.state === 'SHOWDOWN') {
                this.state = 'SHOWDOWN';
                this.currentPlayerIndex = -1;

                const showdownPlayers = unFolded.filter(p => p.holeCards.length === 2);
                if (showdownPlayers.length > 0) {
                    this.distributePot(showdownPlayers, this.board);
                } else {
                    this.pot = 0; // Edge case where everyone folds/leaves
                }
                this.scheduleNextHand();
            }
        } else {
            // Move clockwise to next active player who needs to act or match
            this.currentPlayerIndex = this.getNextActivePlayerIndex(this.currentPlayerIndex);
            this.startTurnTimer(); // Restart timer for next player
        }
    }

    scheduleNextHand() {
        this.clearTurnTimer(); // Stop any active timer on hand end
        if (this.stopNextHand) return;
        setTimeout(() => {
            if (!this.isPaused) {
                this.startNextHand();
            }
        }, 5000);
    }

    startTurnTimer() {
        this.clearTurnTimer();
        if (this.currentPlayerIndex === -1) return; // No active player

        this._turnTimerStarted = Date.now();
        this._turnTimer = setTimeout(() => {
            // Time expired — auto-fold the current player
            const players = this.getActivePlayers();
            const currentPlayer = players[this.currentPlayerIndex];
            if (currentPlayer) {
                this.handleAction(currentPlayer.socketId, 'fold');
            }
        }, this.turnTimerDuration * 1000);
    }

    clearTurnTimer() {
        if (this._turnTimer) {
            clearTimeout(this._turnTimer);
            this._turnTimer = null;
        }
    }

    getTurnTimeLeft() {
        if (!this._turnTimerStarted || this.currentPlayerIndex === -1) return 100;
        const elapsed = (Date.now() - this._turnTimerStarted) / 1000;
        const remaining = Math.max(0, this.turnTimerDuration - elapsed);
        return Math.round((remaining / this.turnTimerDuration) * 100);
    }

    // Phase 6 Controls
    togglePause() {
        this.isPaused = !this.isPaused;
        // If unpausing and we were waiting, try to start
        if (!this.isPaused && this.state === 'WAITING' && !this.stopNextHand) {
            this.startNextHand();
        }
    }

    setStopNextHand() {
        this.stopNextHand = true;
    }

    // Host Settings Updates
    updateGameSettings(sb, bb, ante, timerSeconds) {
        this.smallBlind = Number(sb);
        this.bigBlind = Number(bb);
        this.tableAnte = Number(ante);
        if (timerSeconds !== undefined && timerSeconds >= 10) {
            this.turnTimerDuration = Number(timerSeconds);
        }
    }

    distributePot(showdownPlayers, board) {
        if (!showdownPlayers || showdownPlayers.length === 0) {
            this.pot = 0;
            return;
        }

        // ── STEP 1: Evaluate each player's hand strength ────────────────────
        // Build a map: socketId → pokersolver Hand object (only for non-folded players with cards)
        const Hand = require('pokersolver').Hand;
        const handStrengths = new Map();
        showdownPlayers.forEach(p => {
            if (!p.folded && p.holeCards && p.holeCards.length === 2 && board.length >= 3) {
                const combined = [...new Set([...p.holeCards, ...board])];
                if (combined.length >= 5) {
                    try {
                        handStrengths.set(p.socketId, Hand.solve(combined));
                    } catch (e) {
                        // Edge case: bad card state, give this player a null hand (loses)
                    }
                }
            }
        });

        // ── STEP 2: Build side pot structure ────────────────────────────────
        // Entry: { player, invested, result }
        // Include ALL players who put chips in (including folded)
        let entries = showdownPlayers
            .filter(p => p.invested > 0)
            .map(p => ({ player: p, invested: p.invested, result: 0 }));

        // IMPORTANT: Keep a snapshot of the original entry references so results accumulate correctly
        // even as `entries` is reassigned during the while loop
        const originalEntries = [...entries];

        // Safety: if nobody is eligible, zero the pot and return
        const liveEntries = entries.filter(e => !e.player.folded && handStrengths.has(e.player.socketId));
        if (liveEntries.length === 0) {
            // Everyone folded — should have been caught earlier; just zero pot
            this.pot = 0;
            return;
        }

        let remainingPot = this.pot;

        // ── STEP 3: Process side pot layers ─────────────────────────────────
        while (entries.length > 0 && remainingPot > 0) {
            // Sort by invested amount ascending to find the smallest stack
            entries.sort((a, b) => a.invested - b.invested);

            // Remove players with 0 invested (already resolved)
            entries = entries.filter(e => e.invested > 0);
            if (entries.length === 0) break;

            const capAmount = entries[0].invested; // smallest remaining investment

            // This layer of the pot: capAmount × number of players in this layer
            let layerPot = 0;
            for (const e of entries) {
                const contribution = Math.min(e.invested, capAmount);
                layerPot += contribution;
                e.invested -= contribution;
                remainingPot -= contribution;
            }

            // Determine which non-folded players are eligible for THIS layer
            // Eligible = in this layer's entries AND not folded AND has a valid hand
            const eligiblePlayers = entries.filter(e => !e.player.folded && handStrengths.has(e.player.socketId));
            const handsForLayer = eligiblePlayers.map(e => handStrengths.get(e.player.socketId));

            if (handsForLayer.length === 0) {
                // No live players for this layer — give it to the overall best hand
                // (shouldn't happen in normal play, but as a safety fallback)
                const anyLive = liveEntries[0];
                if (anyLive) anyLive.result += layerPot;
                continue;
            }

            // Use pokersolver to find the winner(s) of this specific layer
            const winningHands = Hand.winners(handsForLayer);
            const winnersForLayer = eligiblePlayers.filter(e => {
                const h = handStrengths.get(e.player.socketId);
                return h && winningHands.includes(h);
            });

            if (winnersForLayer.length === 0) {
                // Fallback: give to first live player
                eligiblePlayers[0].result += layerPot;
                continue;
            }

            // Split layer pot among winners
            const splitAmount = Math.floor(layerPot / winnersForLayer.length);
            winnersForLayer.forEach(w => { w.result += splitAmount; });

            // Odd chips go to player closest to dealer (left of dealer gets priority)
            const odd = layerPot % winnersForLayer.length;
            if (odd > 0) {
                winnersForLayer.sort((a, b) => {
                    let aD = (a.player.seatIndex - this.dealerIndex + 10) % 10;
                    let bD = (b.player.seatIndex - this.dealerIndex + 10) % 10;
                    if (aD === 0) aD = 10;
                    if (bD === 0) bD = 10;
                    return aD - bD;
                });
                for (let i = 0; i < odd; i++) {
                    winnersForLayer[i % winnersForLayer.length].result += 1;
                }
            }

            // Remove players whose investment is fully resolved
            entries = entries.filter(e => e.invested > 0);
        }

        // ── STEP 4: Handle any uncalled single-player remainder ──────────────
        // If only one player remains with uncalled bet (e.g., everyone folded to a raise),
        // return their excess back to them.
        if (remainingPot > 0) {
            // Find any player still in entries with invested > 0
            const uncalled = entries.filter(e => e.invested > 0);
            if (uncalled.length === 1) {
                uncalled[0].result += remainingPot;
                remainingPot = 0;
            } else if (uncalled.length === 0 && remainingPot > 0) {
                // Rare: floating remainder — give to overall best hand
                const topEntry = liveEntries.reduce((best, e) => {
                    const bh = handStrengths.get(best.player.socketId);
                    const eh = handStrengths.get(e.player.socketId);
                    if (!bh) return e;
                    if (!eh) return best;
                    return Hand.winners([bh, eh])[0] === bh ? best : e;
                });
                topEntry.result += remainingPot;
                remainingPot = 0;
            }
        }

        // ── STEP 5: Apply results to player stacks ───────────────────────────
        // Use originalEntries (not the mutated `entries`) to get all accumulated results
        showdownPlayers.forEach(p => {
            // Find this player's entry in the original entries list
            const entry = originalEntries.find(e => e.player.socketId === p.socketId);
            const gain = entry ? entry.result : 0;
            if (gain > 0) {
                p.stack += gain;
                if (!p.folded) p.isAllIn = false; // clearing allIn for winners
            }
        });

        this.pot = 0;
        this.currentBet = 0; // Always reset currentBet after hand distribution
    }


    getPublicState() {
        return {
            id: this.id,
            hostId: this.hostId,
            state: this.state,
            pot: this.pot,
            board: this.board,
            dealerIndex: this.dealerIndex,
            currentPlayerIndex: this.currentPlayerIndex,
            currentBet: this.currentBet,
            isPaused: this.isPaused,
            stopNextHand: this.stopNextHand,
            smallBlind: this.smallBlind,
            bigBlind: this.bigBlind,
            tableAnte: this.tableAnte,
            turnTimerDuration: this.turnTimerDuration,
            turnTimeLeft: this.getTurnTimeLeft(),
            players: Array.from(this.players.values()).map(p => {
                const pJson = p.toJSON();
                // Hide cards unless it's showdown
                if (this.state !== 'SHOWDOWN') {
                    if (pJson.holeCards && pJson.holeCards.length === 2) {
                        pJson.holeCards = ['hidden', 'hidden'];
                    }
                }
                return pJson;
            }),
            seatRequests: Array.from(this.seatRequests.values())
        };
    }

    getPrivateState(socketId) {
        // Build base public state
        const state = this.getPublicState();

        // If the requester is a player, reveal their own cards
        const player = this.players.get(socketId);
        if (player) {
            const playerInState = state.players.find(p => p.socketId === socketId);
            if (playerInState && this.state !== 'SHOWDOWN') {
                playerInState.holeCards = player.holeCards;
            }
        }

        return state;
    }
}

module.exports = Game;
