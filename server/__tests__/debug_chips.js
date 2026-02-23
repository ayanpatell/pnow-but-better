/**
 * Focused test: distributePot chip conservation
 * Tests specific scenarios to find the exact leak source
 */
const Game = require('../classes/Game');
const NO_OP = () => { };

let passed = 0, failed = 0;
function check(cond, name, detail = '') {
    if (cond) { passed++; process.stdout.write(`  ✓ ${name}\n`); }
    else { failed++; process.stdout.write(`  ✗ ${name}\n    → ${detail}\n`); }
}

function buildGame(n, stack = 1000) {
    const g = new Game('host', NO_OP);
    g.updateGameSettings(1, 2, 0, 999);
    for (let i = 0; i < n; i++) {
        const r = g.requestSeat(`p${i}`, `P${i}`, stack, i);
        g.approveSeat(r.request.requestId);
    }
    return g;
}

function total(g) {
    return g.getActivePlayers().reduce((s, p) => s + p.stack, 0) + g.pot;
}

// =================== TEST 1: Simple 3-player, someone raises then everyone folds ===================
console.log('\n=== TEST: Uncalled raise refund ===');
{
    const g = buildGame(3);
    const startChips = total(g);
    g.startGame(); // PRE_FLOP
    // UTG raises to 50
    const p = g.getActivePlayers();
    const utg = p[g.currentPlayerIndex];
    g.handleAction(utg.socketId, 'raise', 50);
    console.log(`  After UTG raise to 50: pot=${g.pot} currentBet=${g.currentBet}`);
    // SB folds
    const sb = p[g.currentPlayerIndex];
    g.handleAction(sb.socketId, 'fold');
    console.log(`  After SB fold: pot=${g.pot}`);
    // BB folds — should give pot to UTG and refund overpay
    const bb = p[g.currentPlayerIndex];
    g.handleAction(bb.socketId, 'fold');
    console.log(`  After BB fold: state=${g.state} pot=${g.pot}`);
    check(g.pot === 0, 'Uncalled raise: pot is 0 after everyone folds', `pot=${g.pot}`);
    check(total(g) === startChips, 'Uncalled raise: no chip leak', `Expected ${startChips}, got ${total(g)}`);
    // UTG should have received the pot minus what SB/BB put in
    console.log(`  UTG stack: ${utg.stack} (started 1000, raised 50, invested ${utg.invested})`);
    console.log(`  SB stack: ${sb.stack}`);
    console.log(`  BB stack: ${bb.stack}`);
    console.log(`  Total: ${total(g)} vs start: ${startChips}`);
}

// =================== TEST 2: 3-player all-in, different stacks ===================
console.log('\n=== TEST: 3-player unequal all-in side pots ===');
{
    const g = new Game('host', NO_OP);
    g.updateGameSettings(5, 10, 0, 999);
    // P0: 100, P1: 200, P2: 300
    const stacks = [100, 200, 300];
    const startTotal = stacks.reduce((a, b) => a + b, 0); // 600
    for (let i = 0; i < 3; i++) {
        const r = g.requestSeat(`p${i}`, `P${i}`, stacks[i], i);
        g.approveSeat(r.request.requestId);
    }
    g.startGame();
    const pl = g.getActivePlayers();
    // Everyone goes all-in
    let safety = 50;
    while (g.state !== 'SHOWDOWN' && safety-- > 0) {
        if (g.currentPlayerIndex === -1) break;
        const cp = pl[g.currentPlayerIndex];
        if (!cp || cp.isAllIn || cp.folded) break;
        g.handleAction(cp.socketId, 'raise', cp.stack + cp.bet);
    }
    console.log(`  After all-in: state=${g.state} pot=${g.pot}`);
    console.log('  Stacks:', pl.map(p => `${p.name}:${p.stack}`).join(', '));
    check(g.state === 'SHOWDOWN', '3P unequal all-in: reaches SHOWDOWN');
    check(g.pot === 0, '3P unequal all-in: pot is 0', `pot=${g.pot}`);
    const finalTotal = pl.reduce((s, p) => s + p.stack, 0);
    check(finalTotal === startTotal, '3P unequal all-in: chips conserved', `${finalTotal} vs ${startTotal}`);
}

// =================== TEST 3: Raise with uncalled portion that needs refund ===================
console.log('\n=== TEST: Raise where only 1 caller, 1 folder → refund needed ===');
{
    const g = buildGame(3, 500);
    const startChips = total(g);
    g.startGame();
    const pl = g.getActivePlayers();
    // UTG raises big
    const utg = pl[g.currentPlayerIndex];
    g.handleAction(utg.socketId, 'raise', 300); // raise to 300
    console.log(`  After UTG raise to 300: pot=${g.pot} utg.bet=${utg.bet}`);
    // SB folds
    const sb = pl[g.currentPlayerIndex];
    g.handleAction(sb.socketId, 'fold');
    // BB calls 300
    const bb = pl[g.currentPlayerIndex];
    g.handleAction(bb.socketId, 'call');
    console.log(`  After BB calls 300: pot=${g.pot} state=${g.state}`);
    // Now play to showdown
    let safety = 200;
    while (g.state !== 'SHOWDOWN' && g.state !== 'WAITING' && safety-- > 0) {
        if (g.currentPlayerIndex === -1) break;
        const cp = pl[g.currentPlayerIndex];
        if (!cp || cp.folded || cp.isAllIn) break;
        g.handleAction(cp.socketId, cp.bet < g.currentBet ? 'call' : 'check');
    }
    console.log(`  Ended: state=${g.state} pot=${g.pot}`);
    console.log(`  Stacks:`, pl.map(p => `${p.name}:${p.stack}`).join(', '));
    check(g.pot === 0, 'Raise+Call: pot is 0 at showdown', `pot=${g.pot}`);
    check(total(g) === startChips, 'Raise+Call: no chip leak', `Expected ${startChips}, got ${total(g)}`);
}

// =================== TEST 4: Simulate the RANDOM strategy pattern that leaks ===
console.log('\n=== TEST: Random raises simulation (5 hands, 3 players) ===');
{
    const g = buildGame(3, 500);
    const startChips = total(g);
    g.startGame();
    for (let h = 1; h <= 5; h++) {
        if (g.state === 'WAITING') break;
        const pl = g.getActivePlayers();
        let safety = 100;
        while (g.state !== 'SHOWDOWN' && g.state !== 'WAITING' && safety-- > 0) {
            if (g.currentPlayerIndex === -1) break;
            const cp = pl[g.currentPlayerIndex];
            if (!cp || cp.folded || cp.isAllIn) break;
            // Random strategy
            const actions = [];
            if (cp.bet >= g.currentBet) actions.push({ type: 'check' });
            if (cp.bet < g.currentBet) { actions.push({ type: 'call' }); actions.push({ type: 'fold' }); }
            const minRaise = g.currentBet + g.lastRaiseAmount || g.bigBlind;
            if (cp.stack > 0) actions.push({ type: 'raise', amount: Math.min(cp.stack + cp.bet, minRaise * 2) });
            const act = actions[Math.floor(Math.random() * actions.length)];
            g.handleAction(cp.socketId, act.type, act.amount);
        }
        const potAfter = g.pot;
        const chipsNow = total(g);
        if (potAfter !== 0) console.log(`  Hand ${h}: pot=${potAfter} NOT ZERO!`);
        if (chipsNow !== startChips) console.log(`  Hand ${h}: LEAK! ${chipsNow} vs ${startChips} (diff=${chipsNow - startChips})`);
        if (h < 5) g.startNextHand();
    }
    const finalChips = total(g);
    check(finalChips === startChips, 'Random sim: no chip leak across 5 hands', `Expected ${startChips}, got ${finalChips}`);
}

console.log('\n===============================');
console.log(`Results: ${passed} passed, ${failed} failed`);
console.log('===============================\n');
process.exit(failed > 0 ? 1 : 0);
