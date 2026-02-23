import React, { useMemo } from 'react';
import './Table.css';
import Seat from './Seat';
import PlayingCard from './PlayingCard';

interface TableProps {
    gameState?: any;
    socketId?: string;
    onSit?: (seatIndex: number) => void;
}

export default function Table({ gameState, socketId, onSit }: TableProps) {
    // useMemo so the 10-seat array is only rebuilt when players or dealer changes
    const seats = useMemo(() => {
        const arr = Array.from({ length: 10 }).map((_, i) => ({ id: i, player: null as any, isDealer: false }));
        if (gameState && gameState.players) {
            const playersList: any[] = Array.isArray(gameState.players)
                ? gameState.players
                : Object.values(gameState.players || {});
            const activePlayers = playersList.filter((pl: any) => pl && pl.stack >= 0);
            const dealerPlayer = activePlayers[gameState.dealerIndex];
            playersList.forEach((p: any) => {
                if (p && p.seatIndex !== undefined && p.seatIndex < 10) {
                    arr[p.seatIndex].player = p;
                    arr[p.seatIndex].isDealer = dealerPlayer?.seatIndex === p.seatIndex;
                }
            });
        }
        return arr;
    }, [gameState?.players, gameState?.dealerIndex]);

    const currentPlayer = gameState?.players?.[gameState?.currentPlayerIndex];
    const turnTimeLeft: number = gameState?.turnTimeLeft ?? 100;

    return (
        <div className="poker-table">
            {seats.map((seat, index) => (
                <Seat
                    key={seat.id}
                    positionIndex={index}
                    player={seat.player}
                    isDealer={seat.isDealer}
                    isActiveTurn={!!currentPlayer && seat.player?.socketId === currentPlayer?.socketId}
                    turnTimeLeft={seat.player?.socketId === currentPlayer?.socketId ? turnTimeLeft : undefined}
                    onSit={onSit}
                    isLocalSocket={seat.player ? socketId === seat.player.socketId : false}
                />
            ))}
            <div className="table-center">
                <div className="pot-container">
                    <div style={{ fontSize: '11px', color: '#888', textTransform: 'uppercase', letterSpacing: '1px' }}>Pot</div>
                    <span className="pot-amount">${gameState?.pot || 0}</span>
                    {gameState?.smallBlind !== undefined && (
                        <div style={{ fontSize: '11px', color: '#888', marginTop: '4px' }}>
                            ${gameState.smallBlind}/${gameState.bigBlind}
                            {gameState.tableAnte > 0 ? ` ante $${gameState.tableAnte}` : ''}
                        </div>
                    )}
                </div>
                <div className="board-cards">
                    {[0, 1, 2, 3, 4].map(i => {
                        const card = gameState?.board?.[i];
                        if (card) {
                            return <PlayingCard key={i} cardInfo={card} className="community-card active" />;
                        }
                        return <div key={i} className="card-placeholder"></div>;
                    })}
                </div>
            </div>
        </div>
    );
}
