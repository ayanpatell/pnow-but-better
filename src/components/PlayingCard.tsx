import React, { memo } from 'react';
import { useSettings } from '@/lib/SettingsContext';
import './PlayingCard.css';

interface PlayingCardProps {
    cardInfo: string; // e.g., 'As', 'Th', '2c'
    hidden?: boolean;
    className?: string;
}

const SUIT_SYMBOLS: Record<string, string> = {
    's': '♠',
    'h': '♥',
    'd': '♦',
    'c': '♣'
};

const SUIT_COLORS: Record<string, string> = {
    's': '#1c1c1e',
    'h': '#ff3b30',
    'd': '#ff3b30',
    'c': '#1c1c1e'
};

// Memoized: only re-renders when cardInfo, hidden, or 4-color setting changes
const PlayingCard = memo(function PlayingCard({ cardInfo, hidden = false, className = '' }: PlayingCardProps) {
    const { useFourColorDeck } = useSettings();

    if (hidden || !cardInfo || cardInfo.length < 2) {
        return (
            <div className={`playing-card card-back ${className}`}>
                <div className="card-back-pattern"></div>
            </div>
        );
    }

    const rank = cardInfo[0] === 'T' ? '10' : cardInfo[0];
    const suitChar = cardInfo[1]?.toLowerCase();
    const symbol = SUIT_SYMBOLS[suitChar] || suitChar;

    let color = SUIT_COLORS[suitChar] || '#000';
    if (useFourColorDeck) {
        if (suitChar === 'd') color = '#007aff'; // iOS Blue
        if (suitChar === 'c') color = '#34c759'; // iOS Green
    }

    return (
        <div className={`playing-card card-face ${className}`} style={{ color }}>
            <div className="card-corner top-left">
                <div className="card-rank">{rank}</div>
                <div className="card-suit-small">{symbol}</div>
            </div>
            <div className="card-center">
                {symbol}
            </div>
            <div className="card-corner bottom-right">
                <div className="card-rank">{rank}</div>
                <div className="card-suit-small">{symbol}</div>
            </div>
        </div>
    );
});

export default PlayingCard;
