import React, { useState } from 'react';
import './ChatLog.css';

interface Message {
    id: number;
    sender: string;
    text: string;
    isLog?: boolean;
}

export default function ChatLog() {
    const [messages, setMessages] = useState<Message[]>([
        { id: 1, sender: 'System', text: 'Game started.', isLog: true },
        { id: 2, sender: 'System', text: 'Alice posts small blind 1', isLog: true },
        { id: 3, sender: 'System', text: 'Bob posts big blind 2', isLog: true },
        { id: 4, sender: 'Charlie', text: 'gl hf!' }
    ]);
    const [input, setInput] = useState('');
    const [isOpen, setIsOpen] = useState(false);

    const sendMessage = (e: React.FormEvent) => {
        e.preventDefault();
        if (!input.trim()) return;
        setMessages(prev => [...prev, { id: Date.now(), sender: 'You', text: input }]);
        setInput('');
    };

    if (!isOpen) {
        return (
            <button className="chat-toggle-btn" onClick={() => setIsOpen(true)}>
                Chat / Log
            </button>
        );
    }

    return (
        <div className="chat-log-container">
            <div className="chat-header">
                <span>Game Log & Chat</span>
                <button className="close-btn" onClick={() => setIsOpen(false)}>✕</button>
            </div>
            <div className="chat-messages invisible-scrollbar">
                {messages.map(msg => (
                    <div key={msg.id} className={`message ${msg.isLog ? 'log-message' : ''}`}>
                        <span className="sender">{msg.sender}:</span> {msg.text}
                    </div>
                ))}
            </div>
            <form className="chat-input-form" onSubmit={sendMessage}>
                <input
                    type="text"
                    placeholder="Type a message..."
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    className="chat-input"
                />
                <button type="submit" className="send-btn">Send</button>
            </form>
        </div>
    );
}
