import React, { useState } from 'react';
import { useSettings } from '@/lib/SettingsContext';
import './ActionBar.css';

interface ActionBarProps {
    isTurn: boolean;
    callAmount: number;
    minRaise: number;
    maxRaise: number;
    potSize: number;
    bigBlind: number;
    queuedAction: string | null;
    onQueueAction: (action: string | null) => void;
    onAction: (action: string, amount?: number) => void;
}

export default function ActionBar({ isTurn, callAmount, minRaise, maxRaise, potSize, bigBlind, queuedAction, onQueueAction, onAction }: ActionBarProps) {
    const [betAmount, setBetAmount] = useState(minRaise);
    const { showBigBlinds } = useSettings();

    const formatChips = (amount: number) => {
        if (!showBigBlinds) return `$${amount}`;
        return `${(amount / bigBlind).toFixed(1)} BB`;
    };

    // If it's not our turn, show the pre-action queue options
    if (!isTurn) {
        return (
            <div className="action-bar-container waiting" style={{ display: 'flex', justifyContent: 'center', gap: '20px', padding: '10px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                    <input
                        type="checkbox"
                        checked={queuedAction === 'check/fold'}
                        onChange={() => onQueueAction(queuedAction === 'check/fold' ? null : 'check/fold')}
                    />
                    Check/Fold
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                    <input
                        type="checkbox"
                        checked={queuedAction === 'call_any'}
                        onChange={() => onQueueAction(queuedAction === 'call_any' ? null : 'call_any')}
                    />
                    Call Any
                </label>
            </div>
        );
    }

    return (
        <div className="action-bar-container active">
            <div className="bet-controls-row">
                <div className="quick-bets">
                    <button className="pn-btn-small" onClick={() => setBetAmount(Math.max(minRaise, Math.floor(potSize * 0.5)))}>1/2 Pot</button>
                    <button className="pn-btn-small" onClick={() => setBetAmount(Math.max(minRaise, potSize))}>Pot</button>
                    <button className="pn-btn-small" onClick={() => setBetAmount(maxRaise)}>All In</button>
                </div>
                <div className="slider-wrapper">
                    <span className="bet-amount">{formatChips(betAmount)}</span>
                    <input
                        type="range"
                        min={minRaise}
                        max={maxRaise}
                        value={betAmount === 0 ? minRaise : betAmount}
                        onChange={(e) => setBetAmount(Number(e.target.value))}
                        className="bet-slider"
                    />
                </div>
            </div>

            <div className="action-buttons-row">
                <button className="button-1 dark btn-fold" onClick={() => onAction('fold')}>Fold</button>
                <button className="button-1 dark btn-call" onClick={() => onAction(callAmount === 0 ? 'check' : 'call')}>
                    {callAmount === 0 ? "Check" : `Call ${formatChips(callAmount)}`}
                </button>
                <button className="button-1 dark btn-raise" onClick={() => onAction(callAmount === 0 ? 'bet' : 'raise', betAmount)}>
                    {callAmount === 0 ? "Bet " : "Raise to "} {formatChips(betAmount)}
                </button>
            </div>
        </div>
    );
}
