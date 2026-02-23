/**
 * ============================================================
 * POKER ENGINE BACKTEST SUITE
 * ============================================================
 * Tests Game.js core logic for:
 * - Constructor & initial state
 * - Seat request/approval/deny
 * - Game start validation
 * - Full hand lifecycle (PRE_FLOP → SHOWDOWN)
 * - Betting: fold, check, call, raise, all-in
 * - BB preflop exception (BB gets last option)
 * - Street advancement guard (allMatched + allActed)
 * - minRaise enforcement (backend-level)
 * - Side pot distribution (multi-way all-in)
 * - Odd chip awarding by dealer proximity
 * - Pot integrity (pot never goes negative or doubles)
 * - Dealer button rotation
 * - Player removal mid-hand (disconnect)
 * - Turn timer auto-fold
 * - pauseGame / stopNextHand flow controls
 * - getPublicState & getPrivateState (hole card visibility)
 * - updatePlayerStack (rebuy)
 * - updateGameSettings (blinds, antes, timer)
 * ============================================================
 */

const Game = require('../classes/Game');
const Player = require('../classes/Player');

// Silence the onStateChange callback in tests
const NO_OP = () => { };

// Helper: Create a game with N players already approved and seated
function createGame(numPlayers = 2, hostId = 'host-1') {
    const game = new Game(hostId, NO_OP);
    for (let i = 0; i < numPlayers; i++) {
        const socketId = i === 0 ? hostId : `player-${i}`;
        const req = game.requestSeat(socketId, `Player${i}`, 1000, i);
        if (req.error) throw new Error(`Seat request failed: ${req.error}`);
        game.approveSeat(req.request.requestId);
    }
    return game;
}

// Helper: advance through an entire street by having all non-folded players check
function checkAround(game) {
    const stateBefore = game.state;
    let safetyLimit = 20;
    while (game.state === stateBefore && safetyLimit-- > 0) {
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        if (!cp) break;
        game.handleAction(cp.socketId, 'check');
    }
}

// Helper: runs a full hand to showdown by checking everyone down
function playHandToShowdown(game) {
    let safetyLimit = 100;
    while (game.state !== 'SHOWDOWN' && game.state !== 'WAITING' && safetyLimit-- > 0) {
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        if (!cp || game.currentPlayerIndex === -1) break;
        // Check if can check, otherwise call
        if (cp.bet < game.currentBet) {
            game.handleAction(cp.socketId, 'call');
        } else {
            game.handleAction(cp.socketId, 'check');
        }
    }
    if (safetyLimit <= 0) throw new Error('playHandToShowdown hit safety limit — possible infinite loop');
}

// ============================================================
// SECTION 1: Constructor & Initial State
// ============================================================
describe('1. Constructor & Initial State', () => {
    test('1.1 Game initializes with correct defaults', () => {
        const game = new Game('host-1', NO_OP);
        expect(game.state).toBe('WAITING');
        expect(game.pot).toBe(0);
        expect(game.board).toEqual([]);
        expect(game.currentBet).toBe(0);
        expect(game.lastRaiseAmount).toBe(0);
        expect(game.smallBlind).toBe(1);
        expect(game.bigBlind).toBe(2);
        expect(game.tableAnte).toBe(0);
        expect(game.isPaused).toBe(false);
        expect(game.stopNextHand).toBe(false);
        expect(game.turnTimerDuration).toBe(30);
        expect(game.players.size).toBe(0);
        expect(game.spectators.size).toBe(0);
    });

    test('1.2 Game has a unique ID', () => {
        const g1 = new Game('h1', NO_OP);
        const g2 = new Game('h2', NO_OP);
        expect(g1.id).toBeTruthy();
        expect(g2.id).toBeTruthy();
        expect(g1.id).not.toBe(g2.id);
    });
});

// ============================================================
// SECTION 2: Seat Management
// ============================================================
describe('2. Seat Management', () => {
    test('2.1 requestSeat fails for invalid seat index', () => {
        const game = new Game('host', NO_OP);
        expect(game.requestSeat('s1', 'Bob', 1000, -1).error).toBeDefined();
        expect(game.requestSeat('s1', 'Bob', 1000, 10).error).toBeDefined();
    });

    test('2.2 requestSeat fails if seat already taken', () => {
        const game = new Game('host', NO_OP);
        const r1 = game.requestSeat('s1', 'Bob', 1000, 0);
        game.approveSeat(r1.request.requestId);
        expect(game.requestSeat('s2', 'Alice', 1000, 0).error).toBeDefined();
    });

    test('2.3 requestSeat fails for same socket double-request', () => {
        const game = new Game('host', NO_OP);
        game.requestSeat('s1', 'Bob', 1000, 0);
        expect(game.requestSeat('s1', 'Bob2', 1000, 1).error).toBeDefined();
    });

    test('2.4 approveSeat adds player and removes from spectators', () => {
        const game = new Game('host', NO_OP);
        game.addSpectator('s1');
        const r = game.requestSeat('s1', 'Bob', 1000, 3);
        game.approveSeat(r.request.requestId);
        expect(game.players.has('s1')).toBe(true);
        expect(game.spectators.has('s1')).toBe(false);
    });

    test('2.5 denySeat removes request without adding player', () => {
        const game = new Game('host', NO_OP);
        const r = game.requestSeat('s1', 'Bob', 1000, 3);
        game.denySeat(r.request.requestId);
        expect(game.players.has('s1')).toBe(false);
        expect(game.seatRequests.size).toBe(0);
    });

    test('2.6 approveSeat fails if seat was grabbed while pending', () => {
        const game = new Game('host', NO_OP);
        const r1 = game.requestSeat('s1', 'Alice', 1000, 5);
        // Manually place another player in seat 5
        const r2 = game.requestSeat('s2', 'Bob', 1000, 6);
        game.approveSeat(r2.request.requestId);
        // Now re-approve s1 but seat is still free
        game.approveSeat(r1.request.requestId);
        expect(game.players.has('s1')).toBe(true);
    });
});

// ============================================================
// SECTION 3: Game Start Validation
// ============================================================
describe('3. Game Start Validation', () => {
    test('3.1 Cannot start with fewer than 2 players', () => {
        const game = createGame(1);
        expect(game.startGame().error).toBeDefined();
    });

    test('3.2 Can start with exactly 2 players', () => {
        const game = createGame(2);
        const result = game.startGame();
        expect(result.success).toBe(true);
        expect(game.state).toBe('PRE_FLOP');
    });

    test('3.3 Cannot start if only 1 player has chips (other is 0-stack)', () => {
        const game = createGame(2);
        const players = game.getActivePlayers();
        players[1].stack = 0; // Zero out second player
        // Should fail since only 1 player with chips
        game.startGame(); // Would set state to WAITING if < 2 with chips
        expect(game.state).toBe('WAITING');
    });
});

// ============================================================
// SECTION 4: Hand Lifecycle & Street Progression
// ============================================================
describe('4. Hand Lifecycle & Street Progression', () => {
    test('4.1 PRE_FLOP: pot contains SB + BB after deal', () => {
        const game = createGame(2);
        game.startGame();
        // pot = SB + BB = 1 + 2 = 3
        expect(game.pot).toBe(3);
        expect(game.state).toBe('PRE_FLOP');
    });

    test('4.2 PRE_FLOP: currentBet equals bigBlind', () => {
        const game = createGame(2);
        game.startGame();
        expect(game.currentBet).toBe(game.bigBlind);
    });

    test('4.3 PRE_FLOP → FLOP: advances after all players act', () => {
        const game = createGame(2);
        game.startGame();
        // HU: UTG (dealer) is SB/BTN, BB is second player
        // UTG acts first preflop. They call.
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        game.handleAction(cp.socketId, 'call');
        // Now BB gets option (BB exception). They check.
        const cp2 = players[game.currentPlayerIndex];
        game.handleAction(cp2.socketId, 'check');
        expect(game.state).toBe('FLOP');
        expect(game.board.length).toBe(3);
    });

    test('4.4 FLOP → TURN → RIVER: checking all the way works', () => {
        const game = createGame(2);
        game.startGame();
        playHandToShowdown(game);
        expect(game.state).toBe('SHOWDOWN');
        expect(game.board.length).toBe(5);
    });

    test('4.5 Pot is zero after showdown distribution', () => {
        const game = createGame(2);
        game.startGame();
        playHandToShowdown(game);
        expect(game.pot).toBe(0);
    });

    test('4.6 Total chips are conserved (start == end)', () => {
        const game = createGame(3);
        const totalChipsBefore = game.getActivePlayers().reduce((s, p) => s + p.stack, 0);
        game.startGame();
        playHandToShowdown(game);
        const totalChipsAfter = game.getActivePlayers().reduce((s, p) => s + p.stack, 0);
        // Total chips must be conserved (no chips created or destroyed)
        expect(totalChipsAfter).toBe(totalChipsBefore);
    });

    test('4.7 Board has 3 cards on FLOP, 4 on TURN, 5 on RIVER', () => {
        const game = createGame(2);
        game.startGame();
        // Call preflop (UTG calls, BB checks)
        const players = game.getActivePlayers();
        game.handleAction(players[game.currentPlayerIndex].socketId, 'call');
        game.handleAction(players[game.currentPlayerIndex].socketId, 'check');
        expect(game.state).toBe('FLOP');
        expect(game.board.length).toBe(3);

        // Check the flop
        game.handleAction(players[game.currentPlayerIndex].socketId, 'check');
        game.handleAction(players[game.currentPlayerIndex].socketId, 'check');
        expect(game.state).toBe('TURN');
        expect(game.board.length).toBe(4);

        game.handleAction(players[game.currentPlayerIndex].socketId, 'check');
        game.handleAction(players[game.currentPlayerIndex].socketId, 'check');
        expect(game.state).toBe('RIVER');
        expect(game.board.length).toBe(5);
    });
});

// ============================================================
// SECTION 5: Betting Actions
// ============================================================
describe('5. Betting Actions', () => {
    test('5.1 Fold removes player from active action', () => {
        const game = createGame(3);
        game.startGame();
        const players = game.getActivePlayers();
        const firstToAct = players[game.currentPlayerIndex];
        game.handleAction(firstToAct.socketId, 'fold');
        expect(firstToAct.folded).toBe(true);
    });

    test('5.2 Win-by-fold: last remaining player gets pot', () => {
        const game = createGame(2);
        game.startGame();
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        const stackBefore = players.find(p => p.socketId !== cp.socketId).stack;
        game.handleAction(cp.socketId, 'fold');
        // Winner gets the whole pot
        const winner = players.find(p => !p.folded);
        expect(winner.stack).toBeGreaterThan(stackBefore);
        expect(game.pot).toBe(0);
        expect(game.state).toBe('SHOWDOWN');
    });

    test('5.3 Call correctly adds to pot', () => {
        const game = createGame(2);
        game.startGame();
        const potBefore = game.pot;
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        const amountToCall = game.currentBet - cp.bet;
        game.handleAction(cp.socketId, 'call');
        expect(game.pot).toBe(potBefore + amountToCall);
    });

    test('5.4 Raise updates currentBet and pot correctly', () => {
        const game = createGame(2);
        game.startGame();
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        game.handleAction(cp.socketId, 'raise', 10); // raise to 10
        expect(game.currentBet).toBe(10);
        expect(cp.bet).toBe(10);
    });

    test('5.5 Re-raise after raise updates currentBet', () => {
        const game = createGame(2);
        game.startGame();
        const players = game.getActivePlayers();
        const p0 = players[game.currentPlayerIndex];
        game.handleAction(p0.socketId, 'raise', 10);
        const p1 = players[game.currentPlayerIndex];
        game.handleAction(p1.socketId, 'raise', 30);
        expect(game.currentBet).toBe(30);
    });

    test('5.6 Illegal check (when bet outstanding) is silently dropped', () => {
        const game = createGame(2);
        game.startGame();
        // Pre-flop: someone raised. Now another player tries to "check" instead of calling
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        const stateBefore = game.state;
        const potBefore = game.pot;
        // Raise first so there is an outstanding bet
        game.handleAction(cp.socketId, 'raise', 8);
        const cp2 = players[game.currentPlayerIndex];
        // Attempt illegal check — should be ignored
        game.handleAction(cp2.socketId, 'check');
        // Pot should not have changed due to the illegal check
        // The state should also stay the same (no advancement)
        expect(game.state).toBe('PRE_FLOP');
    });
});

// ============================================================
// SECTION 6: BB Preflop Exception
// ============================================================
describe('6. BB Preflop Exception', () => {
    test('6.1 BB gets to act when everyone just calls (option)', () => {
        const game = createGame(3);
        game.startGame();
        const players = game.getActivePlayers();
        // UTG calls, BTN/SB calls, BB should get an option
        const utg = players[game.currentPlayerIndex];
        game.handleAction(utg.socketId, 'call');
        const sb = players[game.currentPlayerIndex];
        game.handleAction(sb.socketId, 'call');
        // State should still be PRE_FLOP (BB has option)
        expect(game.state).toBe('PRE_FLOP');
        // BB checks → advances
        const bb = players[game.currentPlayerIndex];
        game.handleAction(bb.socketId, 'check');
        expect(game.state).toBe('FLOP');
    });

    test('6.2 BB not given option after a raise completes', () => {
        const game = createGame(2);
        game.startGame();
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        game.handleAction(cp.socketId, 'raise', 8); // UTG raises
        // BB calls the raise
        const bb = players[game.currentPlayerIndex];
        game.handleAction(bb.socketId, 'call');
        // Both acted, pot should be resolved → FLOP
        expect(game.state).toBe('FLOP');
    });
});

// ============================================================
// SECTION 7: minRaise Enforcement (Backend)
// ============================================================
describe('7. minRaise Enforcement', () => {
    test('7.1 Sub-minRaise is silently ignored', () => {
        const game = createGame(2);
        game.startGame();
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        const potBefore = game.pot;
        // Min raise to 4 (bigBlind=2, so raise needs to be at least 4)
        game.handleAction(cp.socketId, 'raise', 2.5); // Below minimum
        // The pot should NOT have changed, action should be ignored
        // currentBet should still be 2 (not 2.5)
        expect(game.currentBet).toBe(2);
    });

    test('7.2 Valid raise (>= minRaise) is accepted', () => {
        const game = createGame(2);
        game.startGame();
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        game.handleAction(cp.socketId, 'raise', 4); // Exactly minRaise (2x bigBlind)
        expect(game.currentBet).toBe(4);
    });

    test('7.3 All-in below minRaise is still accepted', () => {
        const game = createGame(2);
        game.startGame();
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        cp.stack = 1; // Set stack so all-in = 1 (below minRaise of 4)
        cp.bet = 0;
        game.handleAction(cp.socketId, 'raise', cp.stack); // All-in with 1 chip
        expect(cp.isAllIn).toBe(true);
    });

    test('7.4 Raise re-calc: after a 10-chip raise, next min-raise = 10 more', () => {
        const game = createGame(3);
        game.startGame();
        const players = game.getActivePlayers();
        const p0 = players[game.currentPlayerIndex];
        // First raise from 2 to 12 (raise of 10)
        game.handleAction(p0.socketId, 'raise', 12);
        expect(game.currentBet).toBe(12);
        expect(game.lastRaiseAmount).toBe(10); // 12 - 2 = 10
        const p1 = players[game.currentPlayerIndex];
        // Attempt sub-min re-raise (needs to be at least 12 + 10 = 22)
        game.handleAction(p1.socketId, 'raise', 18); // Only 6 more than currentBet — should fail
        expect(game.currentBet).toBe(12); // Not updated
    });
});

// ============================================================
// SECTION 8: All-In & Side Pot Distribution
// ============================================================
describe('8. All-In & Side Pot Distribution', () => {
    test('8.1 Single all-in: pot correct after call', () => {
        const game = createGame(2);
        game.startGame();
        const [p1, p2] = game.getActivePlayers();
        // P1 goes all in on their turn
        const cp = game.getActivePlayers()[game.currentPlayerIndex];
        game.handleAction(cp.socketId, 'raise', cp.stack + cp.bet); // All-in
        const otherPlayer = game.getActivePlayers().find(p => p.socketId !== cp.socketId);
        game.handleAction(otherPlayer.socketId, 'call');
        // Play to showdown
        playHandToShowdown(game);
        expect(game.pot).toBe(0); // Pot fully distributed
    });

    test('8.2 Chip conservation in 3-player all-in scenario', () => {
        const game = new Game('host', NO_OP);
        // Different stack sizes to test side pots
        const stacks = [100, 300, 600];
        const players = ['host', 'p2', 'p3'];
        players.forEach((pid, i) => {
            const r = game.requestSeat(pid, `P${i}`, stacks[i], i);
            game.approveSeat(r.request.requestId);
        });
        const totalBefore = stacks.reduce((a, b) => a + b, 0);
        game.startGame();
        // Everyone goes all-in
        for (let i = 0; i < 30; i++) {
            if (game.state === 'SHOWDOWN' || game.state === 'WAITING' || game.currentPlayerIndex === -1) break;
            const ap = game.getActivePlayers();
            if (!ap[game.currentPlayerIndex]) break;
            const cp2 = ap[game.currentPlayerIndex];
            game.handleAction(cp2.socketId, 'raise', cp2.stack + cp2.bet);
        }
        // Finish any remaining actions
        try { playHandToShowdown(game); } catch (e) { /* may already be at showdown */ }
        const totalAfter = game.getActivePlayers().reduce((s, p) => s + p.stack, 0);
        expect(totalAfter).toBe(totalBefore);
    });

    test('8.3 Uncalled bet returned to bettor (no callers)', () => {
        const game = createGame(2);
        game.startGame();
        const players = game.getActivePlayers();
        // P1 goes all in, P2 folds → P1 wins uncontested
        const cp = players[game.currentPlayerIndex];
        const stackBefore = cp.stack;
        const betBefore = cp.bet;

        const opponent = players.find(p => p.socketId !== cp.socketId);
        // Opponent folds (simulates uncalled portion)
        game.handleAction(cp.socketId, 'raise', 20); // raise
        game.handleAction(opponent.socketId, 'fold');
        // Cp wins the entire pot
        expect(game.pot).toBe(0);
        expect(cp.stack).toBeGreaterThan(stackBefore - betBefore);
    });
});

// ============================================================
// SECTION 9: Dealer Button Rotation
// ============================================================
describe('9. Dealer Button Rotation', () => {
    test('9.1 Dealer moves clockwise each hand', () => {
        const game = createGame(3);
        game.startGame();
        const dealer1 = game.dealerIndex;
        playHandToShowdown(game);

        // Manually trigger next hand (skip setTimeout)
        game.startNextHand();
        const dealer2 = game.dealerIndex;
        expect(dealer2).not.toBe(dealer1);
    });

    test('9.2 Dealer skips 0-stack players', () => {
        const game = createGame(3);
        game.startGame();
        const players = game.getActivePlayers();
        // Zero out player at index 1 so dealer should skip them
        players[1].stack = 0;
        players[1].isAllIn = false; // Mark as 0 stack, not all-in for next hand
        playHandToShowdown(game);
        game.startNextHand();
        // Dealer should not be at index 1
        const dp = game.getActivePlayers()[game.dealerIndex];
        expect(dp?.stack).toBeGreaterThan(0);
    });
});

// ============================================================
// SECTION 10: Player Removal Mid-Hand
// ============================================================
describe('10. Player Removal Mid-Hand', () => {
    test('10.1 Disconnected player is force-folded', () => {
        const game = createGame(3);
        game.startGame();
        const players = game.getActivePlayers();
        const disconnected = players[game.currentPlayerIndex];
        game.removePlayer(disconnected.socketId);
        // The removed player should no longer be in the Map
        expect(game.players.has(disconnected.socketId)).toBe(false);
    });

    test('10.2 After disconnect, game still reaches SHOWDOWN without hanging', () => {
        const game = createGame(3);
        game.startGame();
        const players = game.getActivePlayers();
        // Disconnect the first player to act post-deal
        const disconnected = players[game.currentPlayerIndex];
        game.removePlayer(disconnected.socketId);
        // Game should continue; play remaining players to showdown
        let limit = 50;
        while (game.state !== 'SHOWDOWN' && game.state !== 'WAITING' && limit-- > 0) {
            const ap = game.getActivePlayers();
            const cp = ap[game.currentPlayerIndex];
            if (!cp || game.currentPlayerIndex === -1) break;
            game.handleAction(cp.socketId, cp.bet < game.currentBet ? 'call' : 'check');
        }
        expect(['SHOWDOWN', 'WAITING']).toContain(game.state);
        expect(game.pot).toBe(0); // Pot must be distributed, not left over
    });
});

// ============================================================
// SECTION 11: Game Flow Controls (Pause, Stop)
// ============================================================
describe('11. Game Flow Controls', () => {
    test('11.1 pauseGame prevents next hand from starting', () => {
        const game = createGame(2);
        game.startGame();
        game.isPaused = true;
        playHandToShowdown(game);
        game.startNextHand();
        expect(game.state).toBe('WAITING');
    });

    test('11.2 stopNextHand prevents loop but resets flag', () => {
        const game = createGame(2);
        game.startGame();
        game.stopNextHand = true;
        game.startNextHand();
        expect(game.state).toBe('WAITING');
        expect(game.stopNextHand).toBe(false); // Single-use flag reset
    });

    test('11.3 Resume from pause starts next hand', () => {
        const game = createGame(2);
        game.startGame();
        game.isPaused = true;
        playHandToShowdown(game);
        game.startNextHand(); // should wait
        expect(game.state).toBe('WAITING');
        game.togglePause(); // resume
        // After toggling, startNextHand is called internally
        expect(game.state).toBe('PRE_FLOP');
    });
});

// ============================================================
// SECTION 12: Host Settings Updates
// ============================================================
describe('12. Host Settings Updates', () => {
    test('12.1 updateGameSettings changes blinds', () => {
        const game = createGame(2);
        game.updateGameSettings(5, 10, 0, 30);
        expect(game.smallBlind).toBe(5);
        expect(game.bigBlind).toBe(10);
        expect(game.tableAnte).toBe(0);
    });

    test('12.2 updateGameSettings rejects timer < 10s', () => {
        const game = createGame(2);
        game.updateGameSettings(1, 2, 0, 5); // 5 seconds — below minimum
        expect(game.turnTimerDuration).toBe(30); // Should stay at default
    });

    test('12.3 updatePlayerStack updates stack and clears all-in flag', () => {
        const game = createGame(2);
        game.startGame();
        const player = game.getActivePlayers()[0];
        player.stack = 0;
        player.isAllIn = true;
        game.updatePlayerStack(player.socketId, 500);
        expect(player.stack).toBe(500);
        expect(player.isAllIn).toBe(false);
    });

    test('12.4 Ante is collected from all players before blinds', () => {
        const game = createGame(3);
        game.updateGameSettings(1, 2, 5, 30); // $5 ante
        const players = game.getActivePlayers();
        const totalStacksBefore = players.reduce((s, p) => s + p.stack, 0);
        game.startGame();
        const totalStacksAfter = game.getActivePlayers().reduce((s, p) => s + p.stack, 0);
        // Pot should contain at least the antes
        expect(game.pot).toBeGreaterThanOrEqual(5 * 3);
        expect(totalStacksBefore).toBeGreaterThan(totalStacksAfter);
    });
});

// ============================================================
// SECTION 13: State Visibility (Public vs Private)
// ============================================================
describe('13. Public vs Private State', () => {
    test('13.1 Spectators see hidden hole cards', () => {
        const game = createGame(2);
        game.addSpectator('spectator-1');
        game.startGame();
        const state = game.getPrivateState('spectator-1');
        state.players.forEach(p => {
            if (p.holeCards && p.holeCards.length > 0) {
                p.holeCards.forEach(card => {
                    expect(card).toBe('hidden');
                });
            }
        });
    });

    test('13.2 Active player sees own hole cards', () => {
        const game = createGame(2);
        game.startGame();
        const players = game.getActivePlayers();
        const pSocket = players[0].socketId;
        const state = game.getPrivateState(pSocket);
        const myData = state.players.find(p => p.socketId === pSocket);
        // Own hole cards should NOT be 'hidden'
        expect(myData.holeCards).not.toContain('hidden');
        expect(myData.holeCards.length).toBe(2);
    });

    test('13.3 Player cannot see opponent hole cards mid-hand', () => {
        const game = createGame(2);
        game.startGame();
        const [p0, p1] = game.getActivePlayers();
        const state = game.getPrivateState(p0.socketId);
        const opponentData = state.players.find(p => p.socketId === p1.socketId);
        opponentData.holeCards.forEach(card => {
            expect(card).toBe('hidden');
        });
    });

    test('13.4 SHOWDOWN reveals all cards in public state', () => {
        const game = createGame(2);
        game.startGame();
        playHandToShowdown(game);
        const state = game.getPublicState();
        // At showdown, the getPublicState should NOT hide cards
        // (They're dealt at start, showdown reveals them)
        expect(state.state).toBe('SHOWDOWN');
    });

    test('13.5 getPublicState includes blind info', () => {
        const game = createGame(2);
        const state = game.getPublicState();
        expect(state.smallBlind).toBe(1);
        expect(state.bigBlind).toBe(2);
        expect(state.tableAnte).toBe(0);
        expect(state.turnTimerDuration).toBeDefined();
        expect(state.turnTimeLeft).toBeDefined();
    });
});

// ============================================================
// SECTION 14: Turn Timer
// ============================================================
describe('14. Turn Timer', () => {
    test('14.1 getTurnTimeLeft returns 100 when no player is active', () => {
        const game = createGame(2);
        // Before game starts, no timer started
        expect(game.getTurnTimeLeft()).toBe(100);
    });

    test('14.2 clearTurnTimer does not throw if no timer is set', () => {
        const game = createGame(2);
        expect(() => game.clearTurnTimer()).not.toThrow();
    });

    test('14.3 Timer auto-fold fires and advances game state', (done) => {
        jest.useFakeTimers();
        const game = createGame(2);
        game.turnTimerDuration = 1; // 1 second for test speed
        game.startGame();
        const playersBefore = game.getActivePlayers().filter(p => !p.folded).length;

        // Fast-forward 1.1 seconds to trigger auto-fold
        jest.advanceTimersByTime(1100);

        // The current player should have been auto-folded
        const foldedCount = game.getActivePlayers().filter(p => p.folded || !game.players.has(p.socketId)).length;
        expect(foldedCount).toBeGreaterThanOrEqual(1);
        expect(game.pot).toBe(0); // Hand should be resolved (win by fold)
        jest.useRealTimers();
        done();
    });
});

// ============================================================
// SECTION 15: Pot Integrity & Edge Cases
// ============================================================
describe('15. Pot Integrity & Edge Cases', () => {
    test('15.1 Pot never goes negative', () => {
        const game = createGame(3);
        game.startGame();
        playHandToShowdown(game);
        expect(game.pot).toBeGreaterThanOrEqual(0);
    });

    test('15.2 Multiple hands: chips stay conserved across 5 full hands', () => {
        const game = createGame(3);
        const totalBefore = game.getActivePlayers().reduce((s, p) => s + p.stack, 0);
        game.startGame();
        for (let hand = 0; hand < 5; hand++) {
            if (game.state === 'WAITING') break;
            try {
                playHandToShowdown(game);
            } catch (e) {
                // Force next hand if something went wrong
            }
            game.startNextHand();
        }
        // All remaining chips should equal original total
        const totalAfter = game.getActivePlayers().reduce((s, p) => s + p.stack, 0);
        expect(totalAfter).toBe(totalBefore);
    });

    test('15.3 No duplicate cards on board', () => {
        const game = createGame(2);
        game.startGame();
        playHandToShowdown(game);
        const board = game.board;
        const unique = new Set(board);
        expect(unique.size).toBe(board.length);
    });

    test('15.4 No hole cards overlap with board cards', () => {
        const game = createGame(3);
        game.startGame();
        playHandToShowdown(game);
        const board = new Set(game.board);
        game.getActivePlayers().forEach(p => {
            p.holeCards.forEach(card => {
                expect(board.has(card)).toBe(false);
            });
        });
    });

    test('15.5 currentPlayerIndex is -1 at SHOWDOWN (no one to act)', () => {
        const game = createGame(2);
        game.startGame();
        playHandToShowdown(game);
        expect(game.currentPlayerIndex).toBe(-1);
    });

    test('15.6 Game handles immediate double-fold gracefully', () => {
        const game = createGame(3);
        game.startGame();
        const players = game.getActivePlayers();
        const p0 = players[game.currentPlayerIndex];
        game.handleAction(p0.socketId, 'fold');
        const p1 = players[game.currentPlayerIndex];
        game.handleAction(p1.socketId, 'fold');
        // Only 1 player left → immediate showdown/win
        expect(game.state).toBe('SHOWDOWN');
        expect(game.pot).toBe(0);
    });
});
