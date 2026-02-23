import React, { memo } from 'react';
import './Seat.css';
import PlayingCard from './PlayingCard';

interface SeatProps {
    positionIndex: number;
    player: {
        name: string;
        stack: number;
        folded?: boolean;
        holeCards?: string[];
        bet?: number;
        lastAction?: string | null;
        isAllIn?: boolean;
    } | null;
    isDealer?: boolean;
    isActiveTurn?: boolean;
    turnTimeLeft?: number; // 0-100 representing %
    onSit?: (index: number) => void;
    isLocalSocket?: boolean;
}

const getSeatStyle = (index: number) => {
    const positions = [
        { top: 20, left: 85 }, // 0
        { top: 50, left: 95 }, // 1
        { top: 80, left: 85 }, // 2
        { top: 95, left: 65 }, // 3
        { top: 95, left: 35 }, // 4
        { top: 80, left: 15 }, // 5
        { top: 50, left: 5 },  // 6
        { top: 20, left: 15 }, // 7
        { top: 5, left: 35 },  // 8
        { top: 5, left: 65 },  // 9
    ];
    const pos = positions[index] || { top: 50, left: 50 };
    return { top: `${pos.top}%`, left: `${pos.left}%` };
};

const getAvatarEmoji = (index: number) => {
    const emojis = ['🧑🏼‍🦱', '👩🏻‍🦰', '🤵🏽‍♂️', '👱🏽‍♀️', '🧔🏻‍♂️', '🧕🏽', '👲🏻', '👨🏿‍🦱', '🧑🏻‍🎤', '👩🏿‍💼'];
    return emojis[index % emojis.length];
};

// Memoized: only re-renders when this specific seat's player data changes
const Seat = memo(function Seat({ positionIndex, player, isDealer, isActiveTurn, turnTimeLeft, onSit, isLocalSocket }: SeatProps) {
    const style = getSeatStyle(positionIndex);

    if (!player) {
        return (
            <div
                className="pn-seat empty-seat"
                style={style}
                onClick={() => onSit && onSit(positionIndex)}
            >
                <div className="pod-avatar" style={{ background: 'transparent', border: '2px dashed rgba(255,255,255,0.2)' }}>
                    <span className="sit-text">+</span>
                </div>
            </div>
        );
    }

    const isFolded = player.folded;
    const isAllIn = player.isAllIn;

    // Timer ring color: green -> yellow -> red
    const timerColor = turnTimeLeft !== undefined
        ? turnTimeLeft > 60 ? '#34c759'
            : turnTimeLeft > 30 ? '#ff9f0a'
                : '#ff3b30'
        : '#34c759';

    return (
        <div className={`pn-seat occupied-seat ${isFolded ? 'folded-seat' : ''} ${isActiveTurn ? 'active-turn-seat' : ''}`} style={style}>
            <div className="player-info">
                <div className="pod-avatar" style={{ position: 'relative' }}>
                    {getAvatarEmoji(positionIndex)}
                    {isDealer && <div className="dealer-button">D</div>}
                    {isActiveTurn && turnTimeLeft !== undefined && (
                        <svg viewBox="0 0 44 44" style={{ position: 'absolute', top: -3, left: -3, width: 50, height: 50 }}>
                            <circle
                                cx="22" cy="22" r="19"
                                fill="none"
                                stroke={timerColor}
                                strokeWidth="2.5"
                                strokeDasharray={`${119.4 * (turnTimeLeft / 100)} 119.4`}
                                strokeLinecap="round"
                                transform="rotate(-90 22 22)"
                                style={{ transition: 'stroke-dasharray 1s linear, stroke 0.5s ease' }}
                            />
                        </svg>
                    )}
                </div>
                <div className="player-name">{player.name}{isAllIn ? ' 🔴' : ''}</div>
                <div className="player-stack">{player.stack.toFixed(2)}</div>
            </div>

            {!isFolded && (
                <div className="hole-cards">
                    {player.holeCards && player.holeCards.length === 2 ? (
                        isLocalSocket ? (
                            <>
                                <PlayingCard cardInfo={player.holeCards[0]} className="hole-card first-card" />
                                <PlayingCard cardInfo={player.holeCards[1]} className="hole-card second-card" />
                            </>
                        ) : (
                            <>
                                <PlayingCard cardInfo="" hidden={true} className="hole-card first-card" />
                                <PlayingCard cardInfo="" hidden={true} className="hole-card second-card" />
                            </>
                        )
                    ) : null}
                </div>
            )}

            {(player.lastAction || (player.bet !== undefined && player.bet > 0)) && (
                <div className="player-bet-bubble">
                    {player.lastAction && (
                        <span style={{ marginRight: '4px', opacity: 0.8, textTransform: 'capitalize' }}>
                            {player.lastAction}
                        </span>
                    )}
                    {player.bet !== undefined && player.bet > 0 && (
                        <>
                            <span className="chip-icon">🪙</span>
                            {player.bet.toFixed(2)}
                        </>
                    )}
                </div>
            )}
        </div>
    );
});

export default Seat;
