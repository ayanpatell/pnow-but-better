const Game = require('./classes/Game');

const rooms = new Map();

let ioInstance = null;

function initRooms(io) {
    ioInstance = io;
}

function createRoom(hostId) {
    const emitUpdate = () => {
        if (ioInstance && game) {
            const clients = ioInstance.sockets.adapter.rooms.get(game.id);
            if (clients) {
                for (const clientId of clients) {
                    ioInstance.to(clientId).emit('roomState', game.getPrivateState(clientId));
                }
            }
        }
    };

    // Pass emitUpdate as the stateChangeCallback for infinite loops
    var game = new Game(hostId, emitUpdate);
    rooms.set(game.id, game);
    return game;
}

function getRoom(roomId) {
    return rooms.get(roomId);
}

function joinRoomSpectator(roomId, socketId) {
    const game = rooms.get(roomId);
    if (!game) return null;
    game.addSpectator(socketId);
    return game;
}

function requestSeat(roomId, socketId, name, buyIn, seatIndex) {
    const game = rooms.get(roomId);
    if (!game) return null;

    const res = game.requestSeat(socketId, name, buyIn, seatIndex);
    if (res.error) return res;

    return { room: game, request: res.request };
}

function approveSeat(roomId, requestId) {
    const game = rooms.get(roomId);
    if (!game) return null;

    game.approveSeat(requestId);
    return game;
}

function denySeat(roomId, requestId) {
    const game = rooms.get(roomId);
    if (!game) return null;

    game.denySeat(requestId);
    return game;
}

function leaveRoom(roomId, socketId) {
    const game = rooms.get(roomId);
    if (game) {
        game.removePlayer(socketId);
        if (game.players.size === 0 && game.spectators.size === 0 && game.hostId !== socketId) {
            rooms.delete(roomId);
        }
    }
}

module.exports = {
    initRooms,
    createRoom,
    getRoom,
    joinRoomSpectator,
    requestSeat,
    approveSeat,
    denySeat,
    leaveRoom
};
