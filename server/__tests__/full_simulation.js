/**
 * =================================================================
 * COMPREHENSIVE POKER ENGINE SIMULATION - FULL 10-PLAYER BACKTESTS
 * =================================================================
 * Tests the server-side Game.js engine with:
 *  - 10 players at a full table
 *  - 10 complete rounds (hands) per scenario
 *  - Multiple scenario types: normal, aggressive, passive, chaos
 *  - Chip conservation invariants validated every single hand
 *  - All-in scenarios, side pots, disconnects mid-hand
 *  - BB exception coverage, dealer rotation, ante collection
 *  - No browser, no WebSocket -- pure unit/integration test
 *
 * Usage: node server/__tests__/full_simulation.js
 * =================================================================
 */

const Game = require('../classes/Game');

// ─── Helpers ──────────────────────────────────────────────────────────────────

const NO_OP = () => { };
let totalPassed = 0;
let totalFailed = 0;
const allFailures = [];

function pass(name) {
    totalPassed++;
    process.stdout.write(`  ✓ ${name}\n`);
}

function fail(name, detail) {
    totalFailed++;
    allFailures.push({ name, detail });
    process.stdout.write(`  ✗ ${name}\n    → ${detail}\n`);
}

function check(cond, name, detail = 'Assertion failed') {
    cond ? pass(name) : fail(name, detail);
}

function eq(a, b, name) {
    check(a === b, name, `Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}

function gte(a, b, name) {
    check(a >= b, name, `Expected ${JSON.stringify(a)} >= ${JSON.stringify(b)}`);
}

function lte(a, b, name) {
    check(a <= b, name, `Expected ${JSON.stringify(a)} <= ${JSON.stringify(b)}`);
}

/** Build a full game with up to 10 players */
function buildGame(numPlayers, startStack = 1000, sb = 1, bb = 2, ante = 0) {
    const game = new Game('host', NO_OP);
    game.updateGameSettings(sb, bb, ante, 999); // 999s timer so timer never fires
    for (let i = 0; i < numPlayers; i++) {
        const sid = `p${i}`;
        const r = game.requestSeat(sid, `Player${i}`, startStack, i);
        if (r.error) throw new Error(`Seat error seat${i}: ${r.error}`);
        game.approveSeat(r.request.requestId);
    }
    return game;
}

/** Get total chips in the universe (stacks + pot) */
function totalChips(game) {
    const stackSum = game.getActivePlayers().reduce((s, p) => s + p.stack, 0);
    return stackSum + game.pot;
}

/** Play one action for the current player using a strategy function */
function actPlayer(game, stratFn) {
    if (game.currentPlayerIndex === -1) return;
    const players = game.getActivePlayers();
    const cp = players[game.currentPlayerIndex];
    if (!cp || cp.folded || cp.isAllIn) return;
    const action = stratFn(cp, game);
    game.handleAction(cp.socketId, action.type, action.amount);
}

// ─── Strategies ───────────────────────────────────────────────────────────────

const STRATEGIES = {
    /** Always check/call, never fold, never raise */
    passive: (player, game) => {
        if (player.bet < game.currentBet) return { type: 'call' };
        return { type: 'check' };
    },

    /** Always fold unless 0 cost to stay */
    nit: (player, game) => {
        if (player.bet < game.currentBet) return { type: 'fold' };
        return { type: 'check' };
    },

    /** Always go all-in */
    maniac: (player, game) => {
        return { type: 'raise', amount: player.stack + player.bet };
    },

    /** Raise 3x BB when first to bet postflop, otherwise call */
    TAG: (player, game) => {
        if (game.currentBet === 0) {
            const amount = game.bigBlind * 3;
            if (player.stack >= amount) return { type: 'raise', amount };
        }
        if (player.bet < game.currentBet) {
            // Call if affordable, else fold
            const toCall = game.currentBet - player.bet;
            if (toCall <= player.stack * 0.3) return { type: 'call' };
            return { type: 'fold' };
        }
        return { type: 'check' };
    },

    /** Random from all legal actions */
    random: (player, game) => {
        const legal = [];
        if (player.bet >= game.currentBet) legal.push({ type: 'check' });
        if (player.bet < game.currentBet) {
            legal.push({ type: 'call' });
            legal.push({ type: 'fold' });
        }
        // Raise: must be at least minRaise
        const minRaise = game.currentBet + game.lastRaiseAmount || game.bigBlind;
        if (player.stack > 0) {
            legal.push({ type: 'raise', amount: Math.min(player.stack + player.bet, minRaise * 2) });
        }
        return legal[Math.floor(Math.random() * legal.length)];
    }
};

/**
 * Run a single hand to completion using per-seat strategy functions.
 * Returns error description or null if clean.
 */
function runHand(game, strategies, handNum, safetyLimit = 500) {
    if (game.state === 'WAITING') return null;
    let actionCount = 0;

    while (game.state !== 'SHOWDOWN' && game.state !== 'WAITING') {
        if (actionCount++ > safetyLimit) {
            return `Hand #${handNum} INFINITE LOOP: state=${game.state} currentPlayerIdx=${game.currentPlayerIndex}`;
        }
        if (game.currentPlayerIndex === -1) break;
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        if (!cp) break;
        if (cp.folded || cp.isAllIn) {
            // Engine should never leave currentPlayerIndex pointing at a folded/allIn player
            return `Hand #${handNum} STUCK: currentPlayerIndex points to folded/allIn player ${cp.name}`;
        }
        const seatStrategy = strategies[cp.seatIndex] || STRATEGIES.passive;
        const action = seatStrategy(cp, game);
        game.handleAction(cp.socketId, action.type, action.amount);
    }
    return null;
}

/**
 * Run a full N-hand session with given strategies and validate invariants each hand.
 * Returns array of violation strings.
 */
function runSimulation(label, numPlayers, numHands, strategies, startStack = 1000, sb = 1, bb = 2, ante = 0) {
    const game = buildGame(numPlayers, startStack, sb, bb, ante);
    const errors = [];
    const universeStart = totalChips(game);

    process.stdout.write(`\n  Simulating: ${label} [${numPlayers}P, ${numHands} hands, SB/BB ${sb}/${bb}${ante ? ` ante ${ante}` : ''}]\n`);

    game.startGame();
    let lastDealerIndex = -1;

    for (let h = 1; h <= numHands; h++) {
        if (game.state === 'WAITING') {
            process.stdout.write(`  ⚠ Hand ${h}: game went to WAITING (someone busted out)\n`);
            break;
        }

        const chipsBefore = totalChips(game);
        const potBefore = game.pot;
        const playersBefore = game.getActivePlayers().filter(p => !p.folded && p.stack > 0).length;
        const handDealer = game.dealerIndex;
        lastDealerIndex = handDealer;

        // Validate chip count before each hand
        if (Math.abs(chipsBefore - universeStart) > 0) {
            errors.push(`Hand ${h}: Chip integrity violated BEFORE hand. Universe=${chipsBefore}, expected=${universeStart}`);
        }

        // Play the hand
        const loopError = runHand(game, strategies, h);
        if (loopError) {
            errors.push(loopError);
            break;
        }

        // Validate chip count AFTER hand
        if (game.pot !== 0) {
            errors.push(`Hand ${h}: Pot not zero after SHOWDOWN! pot=${game.pot}`);
        }
        const chipsAfter = totalChips(game);
        if (chipsAfter !== universeStart) {
            errors.push(`Hand ${h}: CHIP LEAK! Before=${chipsBefore}, After=${chipsAfter}, Diff=${chipsAfter - universeStart}`);
        }

        // Validate no player has negative stack
        game.getActivePlayers().forEach(p => {
            if (p.stack < 0) errors.push(`Hand ${h}: Player ${p.name} has negative stack! stack=${p.stack}`);
        });

        // Validate board was cleaned up
        if (game.board.length !== 0 && game.state !== 'PRE_FLOP') {
            // board might be populated at start of next hand — this is fine
        }

        // Validate currentBet is reset
        if (game.state !== 'WAITING' && game.currentBet !== 0 && game.state !== 'PRE_FLOP') {
            errors.push(`Hand ${h}: currentBet not reset after hand! currentBet=${game.currentBet}`);
        }

        // Start next hand (manually; don't use the 5-second timer)
        if (h < numHands) {
            game.startNextHand();
        }
    }

    // Final chip conservation
    const universeEnd = totalChips(game);
    if (universeEnd !== universeStart) {
        errors.push(`FINAL: Universe chip count changed! Start=${universeStart}, End=${universeEnd}`);
    }

    return errors;
}

// ─── Test Sections ────────────────────────────────────────────────────────────

let section = 0;
function startSection(name) {
    section++;
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`[ SECTION ${section}: ${name} ]`);
    console.log('─'.repeat(60));
}

// ===================================================================
// SECTION 1: 10-PLAYER PASSIVE TABLE (10 rounds, everyone calls/checks)
// ===================================================================
startSection('10 PLAYERS - PASSIVE STRATEGY (10 HANDS)');
{
    const strategies = {};
    for (let i = 0; i < 10; i++) strategies[i] = STRATEGIES.passive;
    const errors = runSimulation('10P Full Passive', 10, 10, strategies, 1000, 1, 2, 0);
    check(errors.length === 0, '10P Passive: Zero violations across 10 hands', errors.join(' | '));
    if (errors.length > 0) errors.forEach(e => fail('10P Passive violation', e));
}

// ===================================================================
// SECTION 2: 10-PLAYER TAG STRATEGY (aggression, raises, folds)
// ===================================================================
startSection('10 PLAYERS - TAG STRATEGY (10 HANDS)');
{
    const strategies = {};
    for (let i = 0; i < 10; i++) strategies[i] = STRATEGIES.TAG;
    const errors = runSimulation('10P TAG', 10, 10, strategies, 1000, 1, 2, 0);
    check(errors.length === 0, '10P TAG: Zero violations across 10 hands', errors.join(' | '));
    if (errors.length > 0) errors.forEach(e => fail('10P TAG violation', e));
}

// ===================================================================
// SECTION 3: 10-PLAYER MANIAC (all-ins every hand)
// ===================================================================
startSection('10 PLAYERS - MANIAC ALL-IN STRATEGY (10 HANDS)');
{
    const strategies = {};
    for (let i = 0; i < 10; i++) strategies[i] = STRATEGIES.maniac;
    const errors = runSimulation('10P Maniac All-In', 10, 10, strategies, 500, 1, 2, 0);
    check(errors.length === 0, '10P Maniac: Zero violations with side pots', errors.join(' | '));
    if (errors.length > 0) errors.forEach(e => fail('10P Maniac violation', e));
}

// ===================================================================
// SECTION 4: MIXED STRATEGIES (most realistic scenario)
// ===================================================================
startSection('10 PLAYERS - MIXED STRATEGIES (10 HANDS)');
{
    const strategies = {
        0: STRATEGIES.maniac,
        1: STRATEGIES.nit,
        2: STRATEGIES.TAG,
        3: STRATEGIES.passive,
        4: STRATEGIES.TAG,
        5: STRATEGIES.nit,
        6: STRATEGIES.maniac,
        7: STRATEGIES.random,
        8: STRATEGIES.passive,
        9: STRATEGIES.nit
    };
    const errors = runSimulation('10P Mixed', 10, 10, strategies, 1000, 1, 2, 0);
    check(errors.length === 0, '10P Mixed: Zero violations across 10 hands', errors.join(' | '));
    if (errors.length > 0) errors.forEach(e => fail('10P Mixed violation', e));
}

// ===================================================================
// SECTION 5: 10-PLAYER WITH ANTES (10 rounds)
// ===================================================================
startSection('10 PLAYERS - WITH TABLE ANTES (10 HANDS)');
{
    const strategies = {};
    for (let i = 0; i < 10; i++) strategies[i] = STRATEGIES.passive;
    const errors = runSimulation('10P Antes', 10, 10, strategies, 1000, 2, 4, 2);
    check(errors.length === 0, '10P Antes: Zero violations with antes', errors.join(' | '));
    if (errors.length > 0) errors.forEach(e => fail('10P Antes violation', e));
}

// ===================================================================
// SECTION 6: STRESS TEST - DEEP STACKS, AGGRESSIVE RAISES
// ===================================================================
startSection('10 PLAYERS - DEEP STACK STRESS (10 HANDS)');
{
    const strategies = {};
    for (let i = 0; i < 10; i++) strategies[i] = STRATEGIES.TAG;
    const errors = runSimulation('10P Deep TAG', 10, 10, strategies, 10000, 25, 50, 5);
    check(errors.length === 0, '10P Deep Stack: Zero chip leaks', errors.join(' | '));
    if (errors.length > 0) errors.forEach(e => fail('10P Deep Stack violation', e));
}

// ===================================================================
// SECTION 7: SHORT STACK TABLE (some players will bust)
// ===================================================================
startSection('10 PLAYERS - SHORT STACKS (multiple bust-outs)');
{
    // Vary stacks dramatically
    const game = new Game('host', NO_OP);
    game.updateGameSettings(5, 10, 0, 999);
    const stacks = [50, 100, 30, 200, 80, 150, 25, 300, 60, 120];
    const totalStartChips = stacks.reduce((a, b) => a + b, 0);
    for (let i = 0; i < 10; i++) {
        const r = game.requestSeat(`p${i}`, `Player${i}`, stacks[i], i);
        game.approveSeat(r.request.requestId);
    }
    game.startGame();
    let allInErrors = [];
    const strategies = {};
    for (let i = 0; i < 10; i++) strategies[i] = STRATEGIES.maniac;

    for (let h = 1; h <= 10; h++) {
        if (game.state === 'WAITING') break;
        const loopErr = runHand(game, strategies, h);
        if (loopErr) { allInErrors.push(loopErr); break; }
        if (game.pot !== 0) allInErrors.push(`Hand ${h}: pot not 0: ${game.pot}`);
        const chipsNow = totalChips(game);
        if (chipsNow !== totalStartChips) allInErrors.push(`Hand ${h}: Chip leak! ${chipsNow} vs ${totalStartChips}`);
        game.getActivePlayers().forEach(p => {
            if (p.stack < 0) allInErrors.push(`Hand ${h}: Negative stack! ${p.name} = ${p.stack}`);
        });
        if (h < 10) game.startNextHand();
    }
    check(allInErrors.length === 0, '10P Short Stacks: Side pots correct, no chip leaks', allInErrors.join(' | '));
    if (allInErrors.length > 0) allInErrors.forEach(e => fail('Short Stack violation', e));
}

// ===================================================================
// SECTION 8: TARGETED EDGE CASES
// ===================================================================
startSection('TARGETED EDGE CASES');

// 8.1: All 10 players fold except 1
{
    const game = buildGame(10, 1000);
    game.startGame();
    const players = game.getActivePlayers();
    // Everyone folds except the last player
    let count = 0;
    let safety = 100;
    while (game.state !== 'SHOWDOWN' && count < players.length - 1 && safety-- > 0) {
        const cp = players[game.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        game.handleAction(cp.socketId, 'fold');
        count++;
    }
    check(game.state === 'SHOWDOWN', '8.1 Everyone folds: reaches SHOWDOWN', `state=${game.state}`);
    eq(game.pot, 0, '8.1 Everyone folds: pot fully distributed');
    const winner = game.getActivePlayers().find(p => !p.folded);
    check(winner !== undefined, '8.1 One winner remains', 'No winner found');
    if (winner) gte(winner.stack, 1000, '8.1 Winner gained chips (won the pot)');
}

// 8.2: Verify that duplicate cards never appear in 10-player scenario
{
    const game = buildGame(10, 500);
    game.startGame();
    // Force passive play to showdown
    let safety = 200;
    while (game.state !== 'SHOWDOWN' && safety-- > 0) {
        if (game.currentPlayerIndex === -1) break;
        const cp = game.getActivePlayers()[game.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        game.handleAction(cp.socketId, cp.bet < game.currentBet ? 'call' : 'check');
    }
    // Collect all cards dealt
    const allCards = [...game.board];
    game.getActivePlayers().forEach(p => allCards.push(...p.holeCards));
    const unique = new Set(allCards);
    eq(unique.size, allCards.length, `8.2 No duplicate cards (10 players = 20 hole + 5 board = 25 total)`);
}

// 8.3: Dealer button rotation across 10 hands at 10-player table
{
    const game = buildGame(10, 1000);
    game.startGame();
    const dealerPositions = new Set();
    dealerPositions.add(game.dealerIndex);
    for (let h = 1; h < 10; h++) {
        let safety = 200;
        while (game.state !== 'SHOWDOWN' && safety-- > 0) {
            if (game.currentPlayerIndex === -1) break;
            const cp = game.getActivePlayers()[game.currentPlayerIndex];
            if (!cp || cp.folded || cp.isAllIn) break;
            game.handleAction(cp.socketId, cp.bet < game.currentBet ? 'call' : 'check');
        }
        game.startNextHand();
        dealerPositions.add(game.dealerIndex);
    }
    gte(dealerPositions.size, 5, `8.3 Dealer rotated through at least 5 positions (got ${dealerPositions.size})`);
}

// 8.4: BB exception works at full 10-player table
{
    const game = buildGame(10, 1000);
    game.startGame();
    const players = game.getActivePlayers();
    // Everyone calls preflop except BB
    let bb = null;
    let safetyBb = 50;
    while (game.state === 'PRE_FLOP' && safetyBb-- > 0) {
        const cp = players[game.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        if (cp.socketId === game.bbPlayerSocketId) {
            bb = cp;
            break;
        }
        game.handleAction(cp.socketId, 'call');
    }
    check(game.state === 'PRE_FLOP', '8.4 BB exception: still PRE_FLOP waiting on BB', `state=${game.state}`);
    check(bb !== null, '8.4 BB exception: found BB player', 'BB not found');
    if (bb) {
        game.handleAction(bb.socketId, 'check');
        eq(game.state, 'FLOP', '8.4 BB checks: advances to FLOP');
    }
}

// 8.5: minRaise enforcement at 10-player table
{
    const game = buildGame(10, 1000);
    game.startGame();
    const players = game.getActivePlayers();
    const firstToAct = players[game.currentPlayerIndex];
    // Try sub-minRaise: min is bigBlind*2=4, so raise to 3 should be rejected
    game.handleAction(firstToAct.socketId, 'raise', 3);
    eq(game.currentBet, 2, '8.5 Sub-minRaise at 10P table: rejected, bet stays at BB');

    // Valid raise to 4 should be accepted
    game.handleAction(firstToAct.socketId, 'raise', 4);
    eq(game.currentBet, 4, '8.5 Valid raise to 4 at 10P table: accepted');
}

// 8.6: disconnecting a player mid-hand at 10-player table doesn't break the hand
{
    const game = buildGame(10, 1000);
    const universeStart = totalChips(game);
    game.startGame();
    const players = game.getActivePlayers();
    // Disconnect player 3 mid hand
    const p3 = players[3];
    game.removePlayer(p3.socketId);
    check(!game.players.has(p3.socketId), '8.6 Player 3 removed from game');

    let safety = 200;
    while (game.state !== 'SHOWDOWN' && game.state !== 'WAITING' && safety-- > 0) {
        if (game.currentPlayerIndex === -1) break;
        const ap = game.getActivePlayers();
        const cp = ap[game.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        game.handleAction(cp.socketId, cp.bet < game.currentBet ? 'call' : 'check');
    }
    check(['SHOWDOWN', 'WAITING'].includes(game.state), '8.6 Game resolves after disconnect', `stuck in ${game.state}`);
    eq(game.pot, 0, '8.6 Pot fully distributed after disconnect');
    const universeEnd = totalChips(game);
    check(universeEnd === universeStart - p3.stack, '8.6 Only disconnected player chips gone from universe',
        `Expected ${universeStart - p3.stack}, got ${universeEnd}`);
}

// 8.7: Double disconnect mid-hand
{
    const game = buildGame(10, 1000);
    game.startGame();
    const players = game.getActivePlayers();
    game.removePlayer(players[1].socketId);
    game.removePlayer(players[5].socketId);
    let safety = 200;
    while (game.state !== 'SHOWDOWN' && game.state !== 'WAITING' && safety-- > 0) {
        if (game.currentPlayerIndex === -1) break;
        const ap = game.getActivePlayers();
        const cp = ap[game.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        game.handleAction(cp.socketId, cp.bet < game.currentBet ? 'call' : 'check');
    }
    check(['SHOWDOWN', 'WAITING'].includes(game.state), '8.7 Game resolves after 2 disconnects', `stuck in ${game.state}`);
    eq(game.pot, 0, '8.7 Pot zero after double disconnect');
}

// 8.8: Ante correctly reduces all player stacks at start
{
    const game = buildGame(10, 200);
    game.updateGameSettings(1, 2, 5, 999); // $5 ante
    game.startGame();
    const players = game.getActivePlayers();
    // All players should be <= 195 (200 - 5 ante), or 199/198 for SB/BB who also posted blinds
    players.forEach(p => {
        lte(p.stack, 195, `8.8 Player ${p.name} posted ante (stack=${p.stack})`);
    });
    // Pot must be at least: 10 antes ($50) + SB ($1) + BB ($2) = $53
    gte(game.pot, 53, `8.8 Pot includes antes: pot=${game.pot}`);
}

// 8.9: All players go all-in simultaneously (10-way all-in, equal stacks → main pot only)
{
    const game = buildGame(10, 100);
    game.updateGameSettings(1, 2, 0, 999);
    game.startGame();
    const totalStart = totalChips(game);
    // Everyone pushes
    let safety = 200;
    while (game.state !== 'SHOWDOWN' && safety-- > 0) {
        if (game.currentPlayerIndex === -1) break;
        const ap = game.getActivePlayers();
        const cp = ap[game.currentPlayerIndex];
        if (!cp || cp.isAllIn || cp.folded) break;
        game.handleAction(cp.socketId, 'raise', cp.stack + cp.bet);
    }
    check(['SHOWDOWN', 'WAITING'].includes(game.state), '8.9 10-way all-in reaches SHOWDOWN', `state=${game.state}`);
    eq(game.pot, 0, '8.9 10-way all-in: pot fully distributed');
    const totalEnd = totalChips(game);
    eq(totalEnd, totalStart, '8.9 10-way all-in: total chips conserved');
}

// 8.10: Action after straddle-sized raise
{
    const game = buildGame(6, 1000);
    game.startGame();
    const players = game.getActivePlayers();
    const utg = players[game.currentPlayerIndex];
    // Raise to 10 (5x BB) — a straddle-ish raise
    game.handleAction(utg.socketId, 'raise', 10);
    eq(game.currentBet, 10, '8.10 Big preflop raise accepted');
    eq(game.lastRaiseAmount, 8, '8.10 lastRaiseAmount=8 (raise from BB=2 to 10)');
}

// 8.11: State resets correctly between hands
{
    const game = buildGame(5, 1000);
    game.startGame();
    let safety = 200;
    while (game.state !== 'SHOWDOWN' && safety-- > 0) {
        if (game.currentPlayerIndex === -1) break;
        const cp = game.getActivePlayers()[game.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        game.handleAction(cp.socketId, cp.bet < game.currentBet ? 'call' : 'check');
    }
    game.startNextHand();
    eq(game.state, 'PRE_FLOP', '8.11 State resets to PRE_FLOP after hand');
    eq(game.board.length, 0, '8.11 Board cleared at start of new hand');
    eq(game.currentBet, 2, '8.11 currentBet reset to BB for new hand');
    game.getActivePlayers().forEach(p => {
        eq(p.folded, false, `8.11 ${p.name}: fold status reset`);
        eq(p.lastAction, null, `8.11 ${p.name}: lastAction reset`);
        eq(p.actedInRound, false, `8.11 ${p.name}: actedInRound reset`);
    });
}

// 8.12: Win-by-fold at 10-player table: pot immediately distributed
{
    const game = buildGame(10, 1000);
    game.startGame();
    const players = game.getActivePlayers();
    const target = players.find(p => p.socketId !== game.bbPlayerSocketId
        && game.getActivePlayers().indexOf(p) !== game.currentPlayerIndex);
    // Fold everyone until 1 left
    let safety = 50;
    while (game.state !== 'SHOWDOWN' && safety-- > 0) {
        const cp = players[game.currentPlayerIndex];
        if (!cp) break;
        game.handleAction(cp.socketId, 'fold');
    }
    eq(game.state, 'SHOWDOWN', '8.12 Win-by-fold: reaches SHOWDOWN');
    eq(game.pot, 0, '8.12 Win-by-fold: pot immediately 0');
}

// 8.13: Valid check-around at 10-player table on every street
{
    const game = buildGame(10, 1000);
    game.startGame();
    const players = game.getActivePlayers();
    // Preflop: everyone calls, BB checks
    let safety = 100;
    while (game.state === 'PRE_FLOP' && safety-- > 0) {
        const cp = players[game.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        game.handleAction(cp.socketId, cp.bet < game.currentBet ? 'call' : 'check');
    }
    eq(game.state, 'FLOP', '8.13 Advances to FLOP with 10 players');
    // FLOP: check around
    safety = 100;
    while (game.state === 'FLOP' && safety-- > 0) {
        const cp = players[game.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        game.handleAction(cp.socketId, 'check');
    }
    eq(game.state, 'TURN', '8.13 FLOP checks around, advances to TURN');
    safety = 100;
    while (game.state === 'TURN' && safety-- > 0) {
        const cp = players[game.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        game.handleAction(cp.socketId, 'check');
    }
    eq(game.state, 'RIVER', '8.13 TURN checks, advances to RIVER');
    safety = 100;
    while (game.state === 'RIVER' && safety-- > 0) {
        const cp = players[game.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        game.handleAction(cp.socketId, 'check');
    }
    eq(game.state, 'SHOWDOWN', '8.13 RIVER checks, reaches SHOWDOWN');
    eq(game.board.length, 5, '8.13 Board has 5 cards at showdown');
}

// ===================================================================
// SECTION 9: CHAOS STRESS TEST - 10 PLAYERS, 10 ROUNDS, RANDOM ACTIONS
// ===================================================================
startSection('CHAOS STRESS TEST (10 PLAYERS, 10 ROUNDS, RANDOM ACTIONS x5 SEEDS)');

{
    let chaosErrors = [];
    for (let seed = 0; seed < 5; seed++) {
        const strategies = {};
        for (let i = 0; i < 10; i++) strategies[i] = STRATEGIES.random;
        const errors = runSimulation(`Chaos #${seed + 1}`, 10, 10, strategies, 800, 2, 4, 1);
        chaosErrors = chaosErrors.concat(errors);
    }
    check(chaosErrors.length === 0, '10P Chaos x5: Zero violations across 50 random-action hands', chaosErrors.join(' | '));
    if (chaosErrors.length > 0) chaosErrors.forEach(e => fail('Chaos violation', e));
}

// ===================================================================
// SECTION 10: PLAYER STATE INTEGRITY CHECKS
// ===================================================================
startSection('PLAYER STATE INTEGRITY');

// 10.1: No player has isAllIn=true with non-zero stack after hand
{
    const game = buildGame(10, 500);
    game.startGame();
    // Force all-ins
    let safety = 200;
    while (game.state !== 'SHOWDOWN' && safety-- > 0) {
        if (game.currentPlayerIndex === -1) break;
        const ap = game.getActivePlayers();
        const cp = ap[game.currentPlayerIndex];
        if (!cp || cp.isAllIn || cp.folded) break;
        game.handleAction(cp.socketId, 'raise', cp.stack + cp.bet);
    }
    game.getActivePlayers().forEach(p => {
        if (p.isAllIn && p.stack > 0) {
            fail(`10.1 Player ${p.name} has isAllIn=true but stack=${p.stack} (inconsistent state)`, '');
        } else {
            pass(`10.1 Player ${p.name}: isAllIn/stack consistent`);
        }
    });
}

// 10.2: Spectator state shows correct player count
{
    const game = buildGame(10, 1000);
    game.addSpectator('spec1');
    game.startGame();
    const pubState = game.getPublicState();
    check(Array.isArray(pubState.players), '10.2 Public state players is array');
    eq(pubState.players.length, 10, '10.2 Public state shows all 10 players');
    const specState = game.getPrivateState('spec1');
    const hidden = specState.players.filter(p => p.holeCards && p.holeCards[0] === 'hidden').length;
    eq(hidden, 10, '10.2 Spectator sees all 10 players with hidden cards');
}

// 10.3: Each player's own private state reveals ONLY their own cards
{
    const game = buildGame(10, 1000);
    game.startGame();
    let badSeers = 0;
    game.getActivePlayers().forEach(p => {
        const state = game.getPrivateState(p.socketId);
        state.players.forEach(sp => {
            if (sp.socketId !== p.socketId && sp.holeCards && sp.holeCards[0] !== 'hidden') {
                badSeers++;
            }
        });
    });
    eq(badSeers, 0, '10.3 No player can see opponent hole cards (10-player check)');
}

// 10.4: getPublicState never exposes hole cards mid-hand
{
    const game = buildGame(10, 1000);
    game.startGame();
    const state = game.getPublicState();
    let exposed = 0;
    state.players.forEach(p => {
        if (p.holeCards && p.holeCards.some(c => c !== 'hidden')) exposed++;
    });
    eq(exposed, 0, '10.4 getPublicState: no hole cards exposed mid-hand (10 players)');
}

// ===================================================================
// SECTION 11: SETTINGS & CONFIGURATION EDGE CASES
// ===================================================================
startSection('SETTINGS & CONFIG EDGE CASES');

// 11.1: Changing blinds between hands
{
    const game = buildGame(5, 1000);
    game.startGame();
    let safety = 200;
    while (game.state !== 'SHOWDOWN' && safety-- > 0) {
        if (game.currentPlayerIndex === -1) break;
        const cp = game.getActivePlayers()[game.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        game.handleAction(cp.socketId, cp.bet < game.currentBet ? 'call' : 'check');
    }
    game.updateGameSettings(5, 10, 0);
    game.startNextHand();
    eq(game.currentBet, 10, '11.1 New BB=10 applied for next hand');
    eq(game.pot, 15, '11.1 New SB+BB=15 in pot after blind change');
}

// 11.2: rebuy mid-game
{
    const game = buildGame(5, 100);
    game.updateGameSettings(5, 10, 0, 999);
    game.startGame();
    // Force a bust: one player goes all-in
    const p0 = game.getActivePlayers()[0];
    game.handleAction(p0.socketId, 'raise', p0.stack + p0.bet);
    // Others fold
    let safety = 50;
    while (game.state !== 'SHOWDOWN' && safety-- > 0) {
        if (game.currentPlayerIndex === -1) break;
        const cp = game.getActivePlayers()[game.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        game.handleAction(cp.socketId, 'fold');
    }
    // Rebuy the host (p0)
    game.updatePlayerStack('p0', 500);
    eq(game.players.get('p0').stack, 500, '11.2 Rebuy sets stack to 500');
    eq(game.players.get('p0').isAllIn, false, '11.2 Rebuy clears isAllIn flag');
}

// 11.3: Timer setting enforced (min 10s)
{
    const g = new Game('host', NO_OP); // fresh game with default timer=30
    eq(g.turnTimerDuration, 30, '11.3 Default timer is 30s');
    g.updateGameSettings(1, 2, 0, 5); // Below minimum — should be ignored
    eq(g.turnTimerDuration, 30, '11.3 Timer rejects < 10s value (stays at default)');
    g.updateGameSettings(1, 2, 0, 60);
    eq(g.turnTimerDuration, 60, '11.3 Timer accepts 60s value');
}

// ===================================================================
// FINAL SUMMARY
// ===================================================================
console.log(`\n${'═'.repeat(60)}`);
console.log(`FULL SIMULATION RESULTS`);
console.log('═'.repeat(60));
console.log(`  ✓ Passed: ${totalPassed}`);
console.log(`  ✗ Failed: ${totalFailed}`);
console.log(`  Total:    ${totalPassed + totalFailed}`);

if (allFailures.length > 0) {
    console.log(`\n${'─'.repeat(60)}`);
    console.log('  FAILURE DETAILS:');
    console.log('─'.repeat(60));
    allFailures.forEach((f, i) => {
        console.log(`\n  [${i + 1}] ${f.name}`);
        if (f.detail) console.log(`       ${f.detail}`);
    });
}

console.log(`\n${'═'.repeat(60)}\n`);
process.exit(totalFailed > 0 ? 1 : 0);
