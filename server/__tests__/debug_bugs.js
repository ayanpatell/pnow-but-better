// Precise diagnostic for the 2 remaining bugs
const Game = require('../classes/Game');
const NO_OP = () => { };

function createGame(num) {
    const g = new Game('host', NO_OP);
    for (let i = 0; i < num; i++) {
        const sid = i === 0 ? 'host' : `p${i}`;
        const r = g.requestSeat(sid, `P${i}`, 1000, i);
        g.approveSeat(r.request.requestId);
    }
    return g;
}

// ============ BUG 1: BB Exception ============
console.log('=== DIAGNOSING BB EXCEPTION BUG ===\n');

const g = createGame(3);
g.startGame();
const p = g.getActivePlayers();

console.log('After startGame:');
console.log('  dealerIndex:', g.dealerIndex);
console.log('  currentPlayerIndex:', g.currentPlayerIndex);
console.log('  state:', g.state);
console.log('  currentBet:', g.currentBet);
console.log('  bigBlind:', g.bigBlind);
console.log('  bbArrayIndex would be:', (g.dealerIndex + 2) % p.length);
p.forEach((pl, i) => {
    console.log(`  Player[${i}] seat=${pl.seatIndex} bet=${pl.bet} actedInRound=${pl.actedInRound} stack=${pl.stack}`);
});

console.log('\n--- UTG acts (calls) ---');
const utg = p[g.currentPlayerIndex];
console.log('  UTG socketId:', utg?.socketId, '(currentPlayerIndex=', g.currentPlayerIndex, ')');
g.handleAction(utg.socketId, 'call');
console.log('  After UTG call: state=', g.state, 'currentPlayerIndex=', g.currentPlayerIndex);
console.log('  bbArrayIndex now:', (g.dealerIndex + 2) % p.length);
console.log('  Condition check: currentPlayerIndex===bbArrayIndex?', g.currentPlayerIndex === (g.dealerIndex + 2) % p.length);

if (g.state !== 'FLOP') {
    console.log('\n--- SB acts (calls) ---');
    const sb = p[g.currentPlayerIndex];
    console.log('  SB socketId:', sb?.socketId);
    g.handleAction(sb.socketId, 'call');
    console.log('  After SB call: state=', g.state, 'currentPlayerIndex=', g.currentPlayerIndex);
    console.log('  bbArrayIndex:', (g.dealerIndex + 2) % p.length);
    console.log('  Condition: currentPlayerIndex===bbArrayIndex?', g.currentPlayerIndex === (g.dealerIndex + 2) % p.length);
    console.log('  Expected: state should still be PRE_FLOP here');
}

// ============ BUG 2: Chip Conservation ============
console.log('\n\n=== DIAGNOSING CHIP LEAK ===\n');

function playHL(game) {
    let limit = 200;
    while (game.state !== 'SHOWDOWN' && game.state !== 'WAITING' && limit-- > 0) {
        if (game.currentPlayerIndex === -1) break;
        const ap = game.getActivePlayers();
        const cp = ap[game.currentPlayerIndex];
        if (!cp) break;
        game.handleAction(cp.socketId, cp.bet < game.currentBet ? 'call' : 'check');
    }
}

const g2 = createGame(3);
const startTotal = g2.getActivePlayers().reduce((s, p) => s + p.stack, 0);
console.log('Start total chips:', startTotal);

g2.startGame();
for (let h = 0; h < 5; h++) {
    if (g2.state === 'WAITING') { console.log(`Hand ${h + 1}: already WAITING, breaking`); break; }
    const potBefore = g2.pot;
    const stacksBefore = g2.getActivePlayers().reduce((s, p) => s + p.stack, 0);
    console.log(`\nHand ${h + 1} start: pot=${potBefore} stacks=${stacksBefore} total=${potBefore + stacksBefore}`);
    playHL(g2);
    const potAfter = g2.pot;
    const stacksAfter = g2.getActivePlayers().reduce((s, p) => s + p.stack, 0);
    console.log(`Hand ${h + 1} end: pot=${potAfter} stacks=${stacksAfter} total=${potAfter + stacksAfter}`);
    if (potAfter !== 0) console.log(`  !! POT NOT ZERO: ${potAfter} chips leaked`);
    g2.startNextHand();
}

const endTotal = g2.getActivePlayers().reduce((s, p) => s + p.stack, 0);
console.log('\nEnd total chips:', endTotal);
console.log('Difference:', endTotal - startTotal, '(should be 0)');
