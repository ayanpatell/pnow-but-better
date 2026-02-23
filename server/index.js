const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const rooms = require('./rooms');

const app = express();
app.use(cors());

const server = http.createServer(app);

const io = new Server(server, {
    cors: {
        origin: "http://localhost:3000",
        methods: ["GET", "POST"]
    }
});

rooms.initRooms(io);

io.on('connection', (socket) => {
    console.log('A user connected:', socket.id);

    const emitRoomState = (roomId, room) => {
        if (!room) return;

        // Ensure room is a Game instance with getPrivateState
        if (typeof room.getPrivateState !== 'function') {
            io.to(roomId).emit('roomState', room);
            return room;
        }

        // Get all socket IDs connected to this logical room
        const clients = io.sockets.adapter.rooms.get(roomId);
        if (clients) {
            for (const clientId of clients) {
                // Generate a custom secure JSON state for this specific user
                const privateState = room.getPrivateState(clientId);
                io.to(clientId).emit('roomState', privateState);
            }
        }

        // Return public state in case callback needs it
        return room.getPublicState ? room.getPublicState() : room;
    };

    socket.on('createRoom', ({ playerName }, callback) => {
        const room = rooms.createRoom(socket.id);
        // Host automatically requests and is approved for Seat 0
        const requestRes = rooms.requestSeat(room.id, socket.id, playerName || 'Host', 1000, 0);
        if (requestRes && requestRes.request) {
            rooms.approveSeat(room.id, requestRes.request.requestId);
        }
        socket.join(room.id);
        const state = emitRoomState(room.id, room);
        callback({ roomId: room.id, state });
    });

    socket.on('spectateRoom', ({ roomId }, callback) => {
        const room = rooms.joinRoomSpectator(roomId, socket.id);
        if (!room) {
            return callback({ error: "Room not found" });
        }
        socket.join(roomId);
        const state = emitRoomState(roomId, room);
        callback({ roomId: room.id, state });
    });

    socket.on('requestSeat', ({ roomId, name, buyIn, seatIndex }, callback) => {
        const res = rooms.requestSeat(roomId, socket.id, name, buyIn, seatIndex);
        if (!res || res.error) {
            return callback({ error: res?.error || "Room not found" });
        }

        // Notify the host UI by emitting the new unified room state
        emitRoomState(roomId, res.room);
        callback({ success: true });
    });

    socket.on('approveSeat', ({ roomId, requestId }) => {
        const room = rooms.getRoom(roomId);
        if (room && room.hostId === socket.id) {
            rooms.approveSeat(roomId, requestId);
            // Always emit state so duplicate/stale requests drop off the UI
            emitRoomState(roomId, room);
        }
    });

    socket.on('denySeat', ({ roomId, requestId }) => {
        const room = rooms.getRoom(roomId);
        if (room && room.hostId === socket.id) {
            rooms.denySeat(roomId, requestId);
            emitRoomState(roomId, room);
        }
    });

    socket.on('startGame', ({ roomId }, callback) => {
        const room = rooms.getRoom(roomId);
        if (room && room.hostId === socket.id) {
            const res = room.startGame();
            if (res && res.error) {
                if (callback) callback({ error: res.error });
            } else {
                emitRoomState(roomId, room);
                if (callback) callback({ success: true });
            }
        }
    });

    socket.on('updatePlayerStack', ({ roomId, targetSocketId, newStack }) => {
        const room = rooms.getRoom(roomId);
        if (room && room.hostId === socket.id) {
            room.updatePlayerStack(targetSocketId, newStack);
            emitRoomState(roomId, room);
        }
    });

    socket.on('action', ({ roomId, action, amount }) => {
        const room = rooms.getRoom(roomId);
        if (room) {
            room.handleAction(socket.id, action, amount);
            emitRoomState(roomId, room);
        }
    });

    socket.on('pauseGame', ({ roomId }) => {
        const room = rooms.getRoom(roomId);
        if (room && room.hostId === socket.id) {
            room.togglePause();
            emitRoomState(roomId, room);
        }
    });

    socket.on('resumeGame', ({ roomId }) => {
        const room = rooms.getRoom(roomId);
        if (room && room.hostId === socket.id) {
            room.togglePause();
            emitRoomState(roomId, room);
        }
    });

    socket.on('stopGameNextHand', ({ roomId }) => {
        const room = rooms.getRoom(roomId);
        if (room && room.hostId === socket.id) {
            room.setStopNextHand();
            emitRoomState(roomId, room);
        }
    });

    socket.on('updateGameSettings', ({ roomId, sb, bb, ante, timer }) => {
        const room = rooms.getRoom(roomId);
        if (room && room.hostId === socket.id) {
            room.updateGameSettings(sb, bb, ante, timer);
            emitRoomState(roomId, room);
        }
    });

    socket.on('disconnect', () => {
        console.log('User disconnected:', socket.id);
    });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
    console.log(`Socket.IO Server running on port ${PORT}`);
});
