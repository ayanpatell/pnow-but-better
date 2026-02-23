class Player {
    constructor(socketId, name, stack, seatIndex) {
        this.socketId = socketId;
        this.name = name;
        this.stack = stack;
        this.seatIndex = seatIndex;
        this.isActive = true;
        this.holeCards = [];
        this.bet = 0;       // Current bet in the active betting round
        this.folded = false;
        this.isAllIn = false;
        this.lastAction = null;
        this.invested = 0; // Total amount put into the pot this entire hand
    }

    resetForNewHand() {
        this.holeCards = [];
        this.bet = 0;
        this.folded = false;
        this.isAllIn = this.stack === 0;
        this.lastAction = null;
        this.actedInRound = false;
        this.invested = 0;
    }

    resetForNextRound() {
        this.bet = 0;
        this.lastAction = null;
        this.actedInRound = false;
    }

    placeBet(amount) {
        const actualBet = Math.min(amount, this.stack);
        this.stack -= actualBet;
        this.bet += actualBet;
        this.invested += actualBet; // Track total investment for side pots
        if (this.stack === 0) {
            this.isAllIn = true;
        }
        this.actedInRound = true;
        return actualBet;
    }

    fold() {
        this.folded = true;
    }

    toJSON() {
        return {
            socketId: this.socketId,
            name: this.name,
            stack: this.stack,
            seatIndex: this.seatIndex,
            isActive: this.isActive,
            holeCards: this.holeCards,
            bet: this.bet,
            folded: this.folded,
            isAllIn: this.isAllIn,
            lastAction: this.lastAction,
            actedInRound: this.actedInRound,
            invested: this.invested
        };
    }
}
module.exports = Player;
