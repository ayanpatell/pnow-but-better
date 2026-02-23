"use client";

import { useState, useEffect } from "react";
import { useRouter } from 'next/navigation';
import { socket } from '@/lib/socket';
import "./page.css";

export default function Home() {
  const [playerName, setPlayerName] = useState("");
  const [isConnecting, setIsConnecting] = useState(false);
  const router = useRouter();

  useEffect(() => {
    socket.on('connect_error', () => {
      setIsConnecting(false);
      alert("Failed to connect to the game server. Ensure backend is running on port 3001.");
    });
    return () => {
      socket.off('connect_error');
    };
  }, []);

  const handleCreateGame = () => {
    if (!playerName.trim()) return alert("Nickname required to play!");

    setIsConnecting(true);
    socket.connect();

    const onConnect = () => {
      socket.emit('createRoom', { playerName }, (response: any) => {
        setIsConnecting(false);
        if (response && response.roomId) {
          router.push(`/game/${response.roomId}?name=${encodeURIComponent(playerName)}`);
        } else {
          alert("Failed to create the room on the server.");
        }
      });
      socket.off('connect', onConnect);
    };

    if (socket.connected) {
      onConnect();
    } else {
      socket.on('connect', onConnect);
    }
  };

  return (
    <div className="lobby-container">
      <div className="lobby-brand">
        <div className="lobby-logo-icon">♠</div>
        <h1>Poker Now</h1>
        <h2>No-Limit Texas Hold'em</h2>
      </div>

      <div className="lobby-box">
        <div className="lobby-box-header">
          <span>&lt; Back</span>
          <h3>Create New Game</h3>
        </div>

        <div className="lobby-input-group">
          <label>Game Type</label>
          <div className="lobby-static-value">No-Limit Hold'em</div>
        </div>

        <div className="lobby-input-group">
          <label>Your Nickname</label>
          <input
            type="text"
            placeholder="e.g. Phil Ivey"
            value={playerName}
            onChange={(e) => setPlayerName(e.target.value)}
            disabled={isConnecting}
            maxLength={15}
          />
        </div>

        <button
          className="button-1 green lobby-submit"
          onClick={handleCreateGame}
          disabled={isConnecting}
        >
          {isConnecting ? "Connecting..." : "Create Game"}
        </button>
      </div>

      <div className="lobby-footer">
        Play poker with friends online • Free forever
      </div>
    </div>
  );
}
