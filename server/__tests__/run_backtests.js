/**
 * Standalone Node.js test runner for the Poker Game Engine.
 * Runs without Jest - directly requires Game.js and runs assertions inline.
 * Usage: node server/__tests__/run_backtests.js
 */
const Game = require('../classes/Game');

const NO_OP = () => { };
let passed = 0;
let failed = 0;
const failures = [];

function assert(condition, testName, message) {
    if (condition) {
        passed++;
        process.stdout.write(`  ✓ ${testName}\n`);
    } else {
        failed++;
        failures.push({ testName, message });
        process.stdout.write(`  ✗ ${testName}\n    → ${message}\n`);
    }
}

function assertEqual(a, b, testName) {
    const ok = a === b;
    assert(ok, testName, ok ? '' : `Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}

function assertGte(a, b, testName) {
    assert(a >= b, testName, `Expected ${a} >= ${b}`);
}

// Helper: Create game with N seated players
function createGame(num, startStacks = 1000) {
    const game = new Game('host', NO_OP);
    for (let i = 0; i < num; i++) {
        const sid = i === 0 ? 'host' : `p${i}`;
        const r = game.requestSeat(sid, `Player${i}`, startStacks, i);
        if (r.error) throw new Error('Seat request failed: ' + r.error);
        game.approveSeat(r.request.requestId);
    }
    return game;
}

// Helper: Play hand to showdown by calling/checking
function playToShowdown(game) {
    let limit = 200;
    while (game.state !== 'SHOWDOWN' && game.state !== 'WAITING' && limit-- > 0) {
        if (game.currentPlayerIndex === -1) break;
        const players = game.getActivePlayers();
        const cp = players[game.currentPlayerIndex];
        if (!cp) break;
        const action = cp.bet < game.currentBet ? 'call' : 'check';
        game.handleAction(cp.socketId, action);
    }
    if (limit <= 0) throw new Error('INFINITE LOOP DETECTED in playToShowdown');
}

// ===========================
// RUN TESTS
// ===========================

console.log('\n==============================================');
console.log('  POKER ENGINE BACKTEST SUITE');
console.log('==============================================\n');

// -----------------------------------------------
console.log('[ 1. Constructor & Initial State ]');
// -----------------------------------------------
try {
    const g = new Game('host', NO_OP);
    assertEqual(g.state, 'WAITING', '1.1 Initial state is WAITING');
    assertEqual(g.pot, 0, '1.2 Initial pot is 0');
    assertEqual(g.currentBet, 0, '1.3 Initial currentBet is 0');
    assertEqual(g.smallBlind, 1, '1.4 Default SB = 1');
    assertEqual(g.bigBlind, 2, '1.5 Default BB = 2');
    assertEqual(g.tableAnte, 0, '1.6 Default ante = 0');
    assertEqual(g.isPaused, false, '1.7 isPaused = false');
    assertEqual(g.stopNextHand, false, '1.8 stopNextHand = false');
    assertEqual(g.turnTimerDuration, 30, '1.9 Default turn timer = 30s');
    assertEqual(g.lastRaiseAmount, 0, '1.10 lastRaiseAmount starts at 0');
} catch (e) { console.error('Constructor test crashed:', e.message); }

// -----------------------------------------------
console.log('\n[ 2. Seat Management ]');
// -----------------------------------------------
try {
    const g = new Game('host', NO_OP);
    assert(g.requestSeat('s1', 'Bob', 1000, -1).error, '2.1 Rejects seat index -1');
    assert(g.requestSeat('s1', 'Bob', 1000, 10).error, '2.2 Rejects seat index 10');

    const r1 = g.requestSeat('s1', 'Alice', 1000, 0);
    g.approveSeat(r1.request.requestId);
    assert(g.requestSeat('s2', 'Bob', 1000, 0).error, '2.3 Rejects double-seat same index');
    assert(g.players.has('s1'), '2.4 Player added after approval');
    assert(!g.spectators.has('s1'), '2.5 Removed from spectators on approval');

    // Double request same socket
    const g2 = new Game('host', NO_OP);
    g2.requestSeat('s5', 'X', 500, 3);
    assert(g2.requestSeat('s5', 'Y', 500, 4).error, '2.6 Rejects double request same socketId');

    // Deny removes request
    const g3 = new Game('host', NO_OP);
    const r3 = g3.requestSeat('s9', 'Z', 500, 5);
    g3.denySeat(r3.request.requestId);
    assert(!g3.players.has('s9'), '2.7 Denied player not added');
    assertEqual(g3.seatRequests.size, 0, '2.8 Request cleaned up on deny');
} catch (e) { console.error('Seat management test crashed:', e.message); }

// -----------------------------------------------
console.log('\n[ 3. Game Start Validation ]');
// -----------------------------------------------
try {
    const g1 = createGame(1);
    assert(g1.startGame().error, '3.1 Cannot start with 1 player');

    const g2 = createGame(2);
    assert(g2.startGame().success, '3.2 Can start with 2 players');
    assertEqual(g2.state, 'PRE_FLOP', '3.3 State is PRE_FLOP after start');
    assertEqual(g2.board.length, 0, '3.4 No board cards yet on PRE_FLOP');
    assertGte(g2.pot, 3, '3.5 Pot has at least SB+BB=3 after deal'); // 1+2=3

    // 0-stack players should be skipped → if only 1 player has chips, goes to WAITING
    const g3 = createGame(2);
    g3.getActivePlayers()[1].stack = 0;
    g3.startGame();
    assertEqual(g3.state, 'WAITING', '3.6 Cannot start if only 1 has chips');
} catch (e) { console.error('Game start test crashed:', e.message); }

// -----------------------------------------------
console.log('\n[ 4. Hand Lifecycle ]');
// -----------------------------------------------
try {
    const g = createGame(2);
    g.startGame();
    assertEqual(g.pot, 3, '4.1 Pot = SB(1) + BB(2) = 3 at deal');
    assertEqual(g.currentBet, 2, '4.2 currentBet = bigBlind at deal');

    // Each player should have 2 hole cards
    g.getActivePlayers().forEach((p, i) => {
        assertEqual(p.holeCards.length, 2, `4.3 Player ${i + 1} has 2 hole cards`);
    });

    playToShowdown(g);
    assertEqual(g.state, 'SHOWDOWN', '4.4 Reached SHOWDOWN');
    assertEqual(g.board.length, 5, '4.5 Board has 5 cards at SHOWDOWN');
    assertEqual(g.pot, 0, '4.6 Pot is 0 after distribution');

    // Chip conservation
    const g2 = createGame(3);
    const totalBefore = g2.getActivePlayers().reduce((s, p) => s + p.stack, 0);
    g2.startGame();
    playToShowdown(g2);
    const totalAfter = g2.getActivePlayers().reduce((s, p) => s + p.stack, 0);
    assertEqual(totalAfter, totalBefore, '4.7 Total chips conserved after hand');
} catch (e) { console.error('Hand lifecycle test crashed:', e.message); }

// -----------------------------------------------
console.log('\n[ 5. Betting Actions ]');
// -----------------------------------------------
try {
    // Fold wins pot
    const g = createGame(2);
    g.startGame();
    const players = g.getActivePlayers();
    const actingPlayer = players[g.currentPlayerIndex];
    const otherPlayer = players.find(p => p.socketId !== actingPlayer.socketId);
    const potBefore = g.pot;
    const stackBefore = otherPlayer.stack;
    g.handleAction(actingPlayer.socketId, 'fold');
    assertEqual(g.pot, 0, '5.1 Pot is 0 after win-by-fold');
    assert(otherPlayer.stack > stackBefore, '5.2 Winner gains chips on fold');
    assertEqual(g.state, 'SHOWDOWN', '5.3 State = SHOWDOWN after everyone folds');

    // Raise updates currentBet
    const g2 = createGame(2);
    g2.startGame();
    const cp = g2.getActivePlayers()[g2.currentPlayerIndex];
    g2.handleAction(cp.socketId, 'raise', 8);
    assertEqual(g2.currentBet, 8, '5.4 currentBet updates after raise');
    assertEqual(cp.bet, 8, '5.5 Player bet matches raised amount');

    // Pot correct after call
    const g3 = createGame(2);
    g3.startGame();
    const potStart = g3.pot;
    const cp3 = g3.getActivePlayers()[g3.currentPlayerIndex];
    const toCall = g3.currentBet - cp3.bet;
    g3.handleAction(cp3.socketId, 'call');
    assertEqual(g3.pot, potStart + toCall, '5.6 Pot increases correctly after call');

    // Illegal check dropped (bet outstanding)
    const g4 = createGame(2);
    g4.startGame();
    const cp4 = g4.getActivePlayers()[g4.currentPlayerIndex];
    g4.handleAction(cp4.socketId, 'raise', 8); // raise
    const cp4b = g4.getActivePlayers()[g4.currentPlayerIndex];
    const betBefore = cp4b.bet;
    const currentBetBefore = g4.currentBet;
    g4.handleAction(cp4b.socketId, 'check'); // illegal - should be dropped
    assertEqual(g4.currentBet, currentBetBefore, '5.7 Illegal check: currentBet unchanged');
    assertEqual(g4.state, 'PRE_FLOP', '5.8 Illegal check: state unchanged');
} catch (e) { console.error('Betting test crashed:', e.message); }

// -----------------------------------------------
console.log('\n[ 6. BB Preflop Exception ]');
// -----------------------------------------------
try {
    // 3 players: UTG calls, BTN(SB) calls, BB should still have option
    const g = createGame(3);
    g.startGame();
    const p = g.getActivePlayers();
    const utg = p[g.currentPlayerIndex];
    g.handleAction(utg.socketId, 'call');
    const sb = p[g.currentPlayerIndex];
    g.handleAction(sb.socketId, 'call');
    // BB still has option — should NOT have advanced to FLOP yet
    assertEqual(g.state, 'PRE_FLOP', '6.1 Still PRE_FLOP after UTG+SB call (BB has option)');
    const bb = p[g.currentPlayerIndex];
    g.handleAction(bb.socketId, 'check');
    assertEqual(g.state, 'FLOP', '6.2 Advances to FLOP after BB checks');
} catch (e) { console.error('BB exception test crashed:', e.message); }

// -----------------------------------------------
console.log('\n[ 7. minRaise Enforcement ]');
// -----------------------------------------------
try {
    // Sub-minRaise ignored
    const g = createGame(2);
    g.startGame();
    const cp = g.getActivePlayers()[g.currentPlayerIndex];
    const betBefore = cp.bet;
    g.handleAction(cp.socketId, 'raise', 2.5); // min should be 4 (2x BB)
    assertEqual(g.currentBet, 2, '7.1 Sub-minRaise ignored: currentBet stays at BB');
    assertEqual(cp.bet, betBefore, '7.2 Sub-minRaise ignored: player bet unchanged');

    // Valid raise accepted
    const g2 = createGame(2);
    g2.startGame();
    const cp2 = g2.getActivePlayers()[g2.currentPlayerIndex];
    g2.handleAction(cp2.socketId, 'raise', 4);
    assertEqual(g2.currentBet, 4, '7.3 Valid raise=4 accepted');
    assertEqual(g2.lastRaiseAmount, 2, '7.4 lastRaiseAmount updated to 2 (raise from 2 to 4)');

    // All-in below minRaise still accepted
    const g3 = createGame(2);
    g3.startGame();
    const cp3 = g3.getActivePlayers()[g3.currentPlayerIndex];
    cp3.stack = 1;
    cp3.bet = 0;
    g3.handleAction(cp3.socketId, 'raise', 1); // all-in for 1 < minRaise of 4
    assert(cp3.isAllIn, '7.5 All-in below minRaise still accepted');

    // Re-raise tracking
    const g4 = createGame(3);
    g4.startGame();
    const p4 = g4.getActivePlayers();
    const p4a = p4[g4.currentPlayerIndex];
    g4.handleAction(p4a.socketId, 'raise', 12); // raise from 2 to 12, raise amount = 10
    assertEqual(g4.lastRaiseAmount, 10, '7.6 lastRaiseAmount=10 after raise-to-12');
    const p4b = p4[g4.currentPlayerIndex];
    g4.handleAction(p4b.socketId, 'raise', 18); // needs >= 22 to re-raise — should fail
    assertEqual(g4.currentBet, 12, '7.7 Sub-re-raise rejected: currentBet stays at 12');
} catch (e) { console.error('minRaise test crashed:', e.message); }

// -----------------------------------------------
console.log('\n[ 8. Chip Conservation (Multi-player) ]');
// -----------------------------------------------
try {
    // 5-player session, 5 hands
    const g = createGame(5, 500);
    const totalStart = g.getActivePlayers().reduce((s, p) => s + p.stack, 0);
    g.startGame();
    for (let h = 0; h < 5; h++) {
        if (g.state === 'WAITING') break;
        try { playToShowdown(g); } catch (e) { break; }
        if (h < 4) g.startNextHand(); // Don't start the 6th hand, we're done
    }
    // Include pot in total (final startNextHand may have posted blinds into pot)
    const totalEnd = g.getActivePlayers().reduce((s, p) => s + p.stack, 0) + g.pot;
    assertEqual(totalEnd, totalStart, '8.1 Chips conserved across 5 hands (5 players)');

    // No duplicate cards on board
    const g2 = createGame(2);
    g2.startGame();
    playToShowdown(g2);
    const uniq = new Set(g2.board);
    assertEqual(uniq.size, g2.board.length, '8.2 No duplicate board cards');

    // No overlap between hole cards and board
    const g3 = createGame(3);
    g3.startGame();
    playToShowdown(g3);
    const boardSet = new Set(g3.board);
    let overlap = false;
    g3.getActivePlayers().forEach(p => {
        p.holeCards.forEach(c => { if (boardSet.has(c)) overlap = true; });
    });
    assert(!overlap, '8.3 No hole cards overlap with board cards');
} catch (e) { console.error('Chip conservation crashed:', e.message); }

// -----------------------------------------------
console.log('\n[ 9. Game Flow Controls ]');
// -----------------------------------------------
try {
    // Pause prevents next hand
    const g = createGame(2);
    g.startGame();
    g.isPaused = true;
    g.startNextHand();
    assertEqual(g.state, 'WAITING', '9.1 Paused game goes to WAITING');

    // stopNextHand single-use flag
    const g2 = createGame(2);
    g2.startGame();
    g2.stopNextHand = true;
    g2.startNextHand();
    assertEqual(g2.state, 'WAITING', '9.2 Stop flag halts next hand');
    assertEqual(g2.stopNextHand, false, '9.3 stopNextHand self-resets after use');

    // Resume from pause
    const g3 = createGame(2);
    g3.startGame();
    g3.isPaused = true;
    g3.startNextHand();
    assertEqual(g3.state, 'WAITING', '9.4 Paused → WAITING');
    g3.togglePause();
    assertEqual(g3.state, 'PRE_FLOP', '9.5 Resume starts PRE_FLOP');
} catch (e) { console.error('Flow controls test crashed:', e.message); }

// -----------------------------------------------
console.log('\n[ 10. Player Disconnect Mid-Hand ]');
// -----------------------------------------------
try {
    const g = createGame(3);
    g.startGame();
    const toKick = g.getActivePlayers()[g.currentPlayerIndex];
    g.removePlayer(toKick.socketId);
    assert(!g.players.has(toKick.socketId), '10.1 Player removed from Map after disconnect');

    let safety = 100;
    while (g.state !== 'SHOWDOWN' && g.state !== 'WAITING' && safety-- > 0) {
        if (g.currentPlayerIndex === -1) break;
        const ap = g.getActivePlayers();
        const cp = ap[g.currentPlayerIndex];
        if (!cp) break;
        g.handleAction(cp.socketId, cp.bet < g.currentBet ? 'call' : 'check');
    }
    assert(['SHOWDOWN', 'WAITING'].includes(g.state), '10.2 Game resolves after disconnect');
    assertEqual(g.pot, 0, '10.3 Pot fully distributed even after disconnect');
} catch (e) { console.error('Disconnect test crashed:', e.message); }

// -----------------------------------------------
console.log('\n[ 11. State Visibility ]');
// -----------------------------------------------
try {
    const g = createGame(2);
    g.addSpectator('spec-1');
    g.startGame();
    const specState = g.getPrivateState('spec-1');
    let specCanSeeCards = false;
    specState.players.forEach(p => {
        if (p.holeCards && p.holeCards[0] !== 'hidden') specCanSeeCards = true;
    });
    assert(!specCanSeeCards, '11.1 Spectators cannot see hole cards');

    const p0 = g.getActivePlayers()[0];
    const privateState = g.getPrivateState(p0.socketId);
    const myPlayer = privateState.players.find(pp => pp.socketId === p0.socketId);
    assert(!myPlayer.holeCards.includes('hidden'), '11.2 Player can see their own cards');

    const oppState = g.getPrivateState(p0.socketId);
    const opp = oppState.players.find(pp => pp.socketId !== p0.socketId);
    const oppHidden = opp.holeCards.every(c => c === 'hidden');
    assert(oppHidden, '11.3 Player cannot see opponent hole cards');

    const pubState = g.getPublicState();
    assert(pubState.smallBlind !== undefined, '11.4 Public state has blinds info');
    assert(pubState.turnTimeLeft !== undefined, '11.5 Public state has turnTimeLeft');
} catch (e) { console.error('Visibility test crashed:', e.message); }

// -----------------------------------------------
console.log('\n[ 12. Settings & Stack Management ]');
// -----------------------------------------------
try {
    const g = createGame(2);
    g.updateGameSettings(5, 10, 2, 60);
    assertEqual(g.smallBlind, 5, '12.1 SB updated');
    assertEqual(g.bigBlind, 10, '12.2 BB updated');
    assertEqual(g.tableAnte, 2, '12.3 Ante updated');
    assertEqual(g.turnTimerDuration, 60, '12.4 Timer updated');

    g.updateGameSettings(1, 2, 0, 5); // too low timer
    assertEqual(g.turnTimerDuration, 60, '12.5 Timer < 10s ignored');

    const g2 = createGame(2);
    g2.startGame();
    const player = g2.getActivePlayers()[0];
    player.stack = 0; player.isAllIn = true;
    g2.updatePlayerStack(player.socketId, 200);
    assertEqual(player.stack, 200, '12.6 Stack updated to 200');
    assertEqual(player.isAllIn, false, '12.7 isAllIn cleared after rebuy');
} catch (e) { console.error('Settings test crashed:', e.message); }

// -----------------------------------------------
console.log('\n[ 13. Antes ]');
// -----------------------------------------------
try {
    const g = createGame(3, 100);
    g.updateGameSettings(1, 2, 5, 30); // $5 ante
    g.startGame();
    // Pot should have at least 3 antes (15) + SB(1) + BB(2) = 18
    assertGte(g.pot, 18, '13.1 Pot includes antes + blinds');
    const players = g.getActivePlayers();
    // Check players have reduced stacks (antes were taken)
    players.forEach((p, i) => {
        assert(p.stack < 100, `13.2 Player ${i} stack reduced by ante`);
    });
} catch (e) { console.error('Antes test crashed:', e.message); }

// -----------------------------------------------
// FINAL SUMMARY
// -----------------------------------------------
console.log('\n==============================================');
console.log(`RESULTS: ${passed} passed, ${failed} failed (${passed + failed} total)`);
console.log('==============================================');

if (failures.length > 0) {
    console.log('\n--- FAILURES ---');
    failures.forEach((f, i) => {
        console.log(`\n[${i + 1}] ${f.testName}`);
        console.log(`    ${f.message}`);
    });
}

process.exit(failed > 0 ? 1 : 0);
