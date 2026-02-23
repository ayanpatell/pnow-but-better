// server/pokerLogic.js
const Hand = require('pokersolver').Hand;

const SUITS = ['s', 'c', 'h', 'd'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];

function createDeck() {
    const deck = [];
    for (const suit of SUITS) {
        for (const rank of RANKS) {
            deck.push(`${rank}${suit}`); // e.g., 'As', 'Th'
        }
    }
    return deck;
}

function shuffle(deck) {
    for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
}

function evaluateWinners(players, board) {
    // players = [{ id, holeCards: [] }, ...]
    if (!players || players.length === 0) return [];
    if (!board || board.length < 3) return players; // Not enough board cards to evaluate

    const hands = players.map(p => {
        // combine hole cards + board and DEDUPLICATE to prevent pokersolver crash
        const combined = [...new Set([...p.holeCards, ...board])];
        if (combined.length < 5) {
            // Not enough unique cards to evaluate (edge case) — treat as worst hand
            return { ...p, solvedHand: null };
        }
        const solvedHand = Hand.solve(combined);
        return { ...p, solvedHand };
    }).filter(h => h.solvedHand !== null); // Remove players with bad card state

    if (hands.length === 0) return players; // Fallback: return all players

    const winners = Hand.winners(hands.map(h => h.solvedHand));

    // Find which players have the winning hands
    const winningPlayers = hands.filter(h => winners.includes(h.solvedHand));
    return winningPlayers;
}


module.exports = {
    createDeck,
    shuffle,
    evaluateWinners
};
