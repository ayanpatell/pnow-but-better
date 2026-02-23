"use client";
import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import Table from '@/components/Table';
import ActionBar from '@/components/ActionBar';
import ChatLog from '@/components/ChatLog';
import { socket } from '@/lib/socket';
import { useSettings } from '@/lib/SettingsContext';
import './game.css';

export default function GameRoom() {
    const params = useParams();
    const searchParams = useSearchParams();
    const roomId = params.roomId as string;
    const [gameState, setGameState] = useState<any>(null);

    // Spectator Sit Request State
    const [sitTarget, setSitTarget] = useState<number | null>(null);
    const [sitName, setSitName] = useState("");
    const [sitBuyIn, setSitBuyIn] = useState("1000");

    // Options Modal State (Host only)
    const [isOptionsOpen, setIsOptionsOpen] = useState(false);
    const [editStacks, setEditStacks] = useState<{ [key: string]: string }>({});
    const [editSB, setEditSB] = useState(1);
    const [editBB, setEditBB] = useState(2);
    const [editAnte, setEditAnte] = useState(0);
    const [editTimer, setEditTimer] = useState(30);

    // Winner toast
    const [winnerToast, setWinnerToast] = useState<string | null>(null);

    // User Settings Modal State (Everyone)
    const [isUserSettingsOpen, setIsUserSettingsOpen] = useState(false);
    const { useFourColorDeck, setUseFourColorDeck, showBigBlinds, setShowBigBlinds } = useSettings();

    // Phase 6: Pre-Action Queue
    const [queuedAction, setQueuedAction] = useState<string | null>(null);

    // Derived Turn State for Pre-Actions
    const isMyTurn = gameState?.currentPlayerIndex !== undefined &&
        gameState?.players?.[gameState.currentPlayerIndex]?.socketId === socket.id;

    useEffect(() => {
        socket.connect();

        // Connect as spectator by default
        socket.emit('spectateRoom', { roomId }, (res: any) => {
            if (res?.error) alert(res.error);
        });

        const handleRoomState = (state: any) => {
            setGameState((prev: any) => {
                // Detect SHOWDOWN transition for winner toast
                if (state.state === 'SHOWDOWN' && prev?.state !== 'SHOWDOWN') {
                    const winners = state.players
                        .filter((p: any) => !p.folded && p.holeCards && p.holeCards[0] !== 'hidden')
                        .map((p: any) => p.name);
                    if (winners.length > 0) {
                        const msg = winners.length === 1
                            ? `🏆 ${winners[0]} wins the pot!`
                            : `🏆 ${winners.join(' & ')} split the pot!`;
                        setWinnerToast(msg);
                        setTimeout(() => setWinnerToast(null), 5000);
                    }
                }
                return state;
            });
        };

        socket.on('roomState', handleRoomState);

        return () => {
            socket.off('roomState', handleRoomState);
        };
    }, [roomId]);

    // Auto-Execute Queued Action when it becomes our turn
    useEffect(() => {
        if (!isMyTurn || !queuedAction || !gameState) return;

        const myPlayer = gameState.players.find((p: any) => p.socketId === socket.id);
        const callAmount = gameState.currentBet ? Math.max(0, gameState.currentBet - (myPlayer?.bet || 0)) : 0;

        if (queuedAction === 'check/fold') {
            socket.emit('action', { roomId, action: callAmount === 0 ? 'check' : 'fold' });
        } else if (queuedAction === 'call_any') {
            socket.emit('action', { roomId, action: callAmount === 0 ? 'check' : 'call' });
        }

        setQueuedAction(null); // Clear queue after execution
    }, [isMyTurn, queuedAction, gameState, roomId]);

    const handleStartGame = () => {
        socket.emit('startGame', { roomId }, (res: any) => {
            if (res?.error) {
                alert(res.error);
            }
        });
    };

    const handleUpdateStack = (socketId: string) => {
        const newStack = editStacks[socketId];
        if (newStack !== undefined) {
            socket.emit('updatePlayerStack', { roomId, targetSocketId: socketId, newStack: Number(newStack) });
            alert('Stack updated!');
        }
    };

    const handleSitRequest = () => {
        if (!sitName || !sitBuyIn || sitTarget === null) return;

        socket.emit('requestSeat', {
            roomId,
            name: sitName,
            buyIn: Number(sitBuyIn),
            seatIndex: sitTarget
        }, (res: any) => {
            if (res?.error) {
                alert(res.error);
            } else {
                alert("Request sent to host. Waiting for approval...");
            }
        });
        setSitTarget(null);
    };

    const approveRequest = (requestId: string) => {
        socket.emit('approveSeat', { roomId, requestId });
    };

    const denyRequest = (requestId: string) => {
        socket.emit('denySeat', { roomId, requestId });
    };

    return (
        <>
            <div className="game-layout">
                <header className="game-header">
                    <div className="room-info">Room: {roomId}</div>
                    <div style={{ display: 'flex', gap: '10px' }}>
                        <button className="button-1 dark" onClick={() => setIsUserSettingsOpen(true)}>Settings</button>
                        {gameState && gameState.hostId === socket.id && (gameState.state === 'WAITING' || gameState.state === 'SHOWDOWN' || gameState.state === undefined) && (
                            <button className="button-1 green" onClick={handleStartGame}>Start Game</button>
                        )}
                        {gameState && gameState.hostId === socket.id && (
                            <button className="button-1 dark" onClick={() => {
                                setEditSB(gameState.smallBlind || 1);
                                setEditBB(gameState.bigBlind || 2);
                                setEditAnte(gameState.tableAnte || 0);
                                setEditTimer(gameState.turnTimerDuration || 30);
                                setIsOptionsOpen(true);
                            }}>Host Options</button>
                        )}
                    </div>
                </header>

                {/* Host Approval Queue */}
                {gameState && gameState.hostId === socket.id && gameState.seatRequests?.length > 0 && (
                    <div className="host-approval-container">
                        {gameState.seatRequests.map((req: any) => (
                            <div key={req.requestId} className="host-request-card">
                                <div><strong>{req.name}</strong> wants to sit at Seat <strong>{req.seatIndex}</strong></div>
                                <div>Buy-in: ${req.buyIn}</div>
                                <div className="request-card-actions">
                                    <button className="btn-submit" onClick={() => approveRequest(req.requestId)}>Approve</button>
                                    <button className="btn-cancel" onClick={() => denyRequest(req.requestId)}>Deny</button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                <main className="game-main">
                    <Table
                        gameState={gameState}
                        socketId={socket.id}
                        onSit={(index) => setSitTarget(index)}
                    />
                </main>

                <ChatLog />

                <ActionBar
                    isTurn={isMyTurn}
                    callAmount={gameState?.currentBet ? Math.max(0, gameState.currentBet - (gameState.players?.find((p: any) => p.socketId === socket.id)?.bet || 0)) : 0}
                    minRaise={gameState?.currentBet ? gameState.currentBet * 2 : 100}
                    maxRaise={gameState?.players?.find((p: any) => p.socketId === socket.id)?.stack || 1000}
                    potSize={gameState?.pot || 0}
                    bigBlind={gameState?.bigBlind || 2}
                    queuedAction={queuedAction}
                    onQueueAction={setQueuedAction}
                    onAction={(action, amount) => {
                        socket.emit('action', { roomId, action, amount });
                        setQueuedAction(null); // Clear queue on manual action too
                    }}
                />

                {/* Sit Request Modal */}
                {sitTarget !== null && (
                    <div className="modal-overlay">
                        <div className="modal-content">
                            <h3>Take Seat {sitTarget}</h3>

                            <label>Your Name</label>
                            <input
                                type="text"
                                placeholder="e.g. Phil Ivey"
                                value={sitName}
                                onChange={(e) => setSitName(e.target.value)}
                                maxLength={15}
                            />

                            <label>Buy-in Amount</label>
                            <input
                                type="number"
                                value={sitBuyIn}
                                onChange={(e) => setSitBuyIn(e.target.value)}
                            />

                            <div className="modal-actions">
                                <button className="btn-cancel" onClick={() => setSitTarget(null)}>Cancel</button>
                                <button className="btn-submit" onClick={handleSitRequest}>Request Seat</button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Host Options Modal */}
                {isOptionsOpen && gameState && (
                    <div className="modal-overlay">
                        <div className="modal-content" style={{ width: '400px' }}>
                            <h3>Game Options</h3>

                            <div className="settings-section">
                                <h4>Table Structure</h4>
                                <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                                    <div>
                                        <label style={{ display: 'block', fontSize: '12px', color: '#888' }}>SB</label>
                                        <input type="number" style={{ width: '60px' }} value={editSB} onChange={e => setEditSB(Number(e.target.value))} />
                                    </div>
                                    <div>
                                        <label style={{ display: 'block', fontSize: '12px', color: '#888' }}>BB</label>
                                        <input type="number" style={{ width: '60px' }} value={editBB} onChange={e => setEditBB(Number(e.target.value))} />
                                    </div>
                                    <div>
                                        <label style={{ display: 'block', fontSize: '12px', color: '#888' }}>Ante</label>
                                        <input type="number" style={{ width: '60px' }} value={editAnte} onChange={e => setEditAnte(Number(e.target.value))} />
                                    </div>
                                    <div>
                                        <label style={{ display: 'block', fontSize: '12px', color: '#888' }}>Timer (s)</label>
                                        <input type="number" min={10} max={120} style={{ width: '60px' }} value={editTimer} onChange={e => setEditTimer(Number(e.target.value))} />
                                    </div>
                                    <button className="button-1 green" style={{ marginTop: '16px' }} onClick={() => {
                                        socket.emit('updateGameSettings', { roomId, sb: editSB, bb: editBB, ante: editAnte, timer: editTimer });
                                        alert('Table structure updated!');
                                    }}>Update</button>
                                </div>
                            </div>

                            <div className="settings-section">
                                <h4>Manage Player Stacks</h4>
                                {gameState.players && gameState.players.length > 0 ? (
                                    <ul style={{ listStyle: 'none', padding: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                        {gameState.players.map((p: any) => (
                                            <li key={p.socketId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                <span>{p.name} (Seat {p.seatIndex})</span>
                                                <div style={{ display: 'flex', gap: '5px' }}>
                                                    <input
                                                        type="number"
                                                        style={{ width: '80px', padding: '4px' }}
                                                        placeholder={p.stack.toString()}
                                                        value={editStacks[p.socketId] ?? p.stack}
                                                        onChange={(e) => setEditStacks({ ...editStacks, [p.socketId]: e.target.value })}
                                                    />
                                                    <button className="button-1 green" style={{ padding: '4px 8px', fontSize: '0.8rem' }} onClick={() => handleUpdateStack(p.socketId)}>Update</button>
                                                </div>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p style={{ fontSize: '0.85rem', color: '#aaa' }}>No players seated yet.</p>
                                )}
                            </div>

                            <div className="settings-section">
                                <h4>Game Flow Controls</h4>
                                <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                                    <button
                                        className={`button-1 ${gameState.isPaused ? 'green' : 'red'}`}
                                        onClick={() => socket.emit(gameState.isPaused ? 'resumeGame' : 'pauseGame', { roomId })}
                                    >
                                        {gameState.isPaused ? 'Resume Game' : 'Pause Game'}
                                    </button>
                                    <button
                                        className="button-1 dark"
                                        onClick={() => {
                                            socket.emit('stopGameNextHand', { roomId });
                                            alert("Game will stop dealing after this hand concludes.");
                                        }}
                                        disabled={gameState.stopNextHand}
                                    >
                                        {gameState.stopNextHand ? 'Stopping Next Hand...' : 'Stop Next Hand'}
                                    </button>
                                </div>
                            </div>

                            <div className="modal-actions" style={{ marginTop: '20px' }}>
                                <button className="btn-cancel" onClick={() => setIsOptionsOpen(false)}>Close</button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Global User Settings Modal */}
                {isUserSettingsOpen && (
                    <div className="modal-overlay">
                        <div className="modal-content" style={{ width: '350px' }}>
                            <h3>Personal Settings</h3>

                            <div className="settings-section" style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                                    <span>4-Color Deck (Green Clubs, Blue Diamonds)</span>
                                    <input
                                        type="checkbox"
                                        style={{ width: '20px', height: '20px' }}
                                        checked={useFourColorDeck}
                                        onChange={(e) => setUseFourColorDeck(e.target.checked)}
                                    />
                                </label>

                                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
                                    <span>Show chips in Big Blinds</span>
                                    <input
                                        type="checkbox"
                                        style={{ width: '20px', height: '20px' }}
                                        checked={showBigBlinds}
                                        onChange={(e) => setShowBigBlinds(e.target.checked)}
                                    />
                                </label>
                            </div>

                            <div className="modal-actions" style={{ marginTop: '20px' }}>
                                <button className="button-1 green" onClick={() => setIsUserSettingsOpen(false)}>Done</button>
                            </div>
                        </div>
                    </div>
                )}
            </div>

            {/* Winner Toast Notification */}
            {winnerToast && (
                <div style={{
                    position: 'fixed',
                    top: '50%',
                    left: '50%',
                    transform: 'translate(-50%, -50%)',
                    background: 'rgba(0, 0, 0, 0.92)',
                    border: '1px solid rgba(255,255,255,0.15)',
                    borderRadius: '18px',
                    padding: '22px 40px',
                    color: '#fff',
                    fontSize: '1.5rem',
                    fontWeight: 700,
                    textAlign: 'center',
                    zIndex: 9999,
                    backdropFilter: 'blur(20px)',
                    boxShadow: '0 12px 50px rgba(0,0,0,0.8)',
                    pointerEvents: 'none',
                    animation: 'winnerFadeInOut 5s ease forwards'
                }}>
                    {winnerToast}
                </div>
            )}
        </>
    );
}
