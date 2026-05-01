const express = require('express');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();

(async () => {
  let server;
  let protocol = 'http';

  try {
    let key, cert;
    if (fs.existsSync('key.pem') && fs.existsSync('cert.pem')) {
      key = fs.readFileSync('key.pem');
      cert = fs.readFileSync('cert.pem');
    } else {
      const selfsigned = require('selfsigned');
      const attrs = [{ name: 'commonName', value: 'cyberchess.local' }];
      const pems = await selfsigned.generate(attrs, { days: 365 });
      key = pems.private;
      cert = pems.cert;
      fs.writeFileSync('key.pem', key);
      fs.writeFileSync('cert.pem', cert);
    }
    
    server = require('https').createServer({ key, cert }, app);
    protocol = 'https';
  } catch (e) {
    server = require('http').createServer(app);
    console.log('[!] Running in HTTP mode (WebRTC might fail on LAN). Install selfsigned package to enable HTTPS.');
    console.error('[!] HTTPS Error:', e);
  }

  const io = new Server(server, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"]
    }
  });

  app.use(express.static(path.join(__dirname, 'public')));

  // Basic matchmaking logic
  let currentRoom = 1;
  let waitingPlayer = null;

  io.on('connection', (socket) => {
    console.log(`[+] User connected: ${socket.id}`);

    // Auto-join a room
    if (waitingPlayer) {
      socket.join(`room-${currentRoom}`);
      console.log(`[+] User ${socket.id} joined room-${currentRoom}`);
      
      // Start game and assign colors simultaneously
      io.to(waitingPlayer).emit('gameStart', { room: `room-${currentRoom}`, color: 'white' });
      socket.emit('gameStart', { room: `room-${currentRoom}`, color: 'black' });
      
      waitingPlayer = null;
      currentRoom++;
    } else {
      socket.join(`room-${currentRoom}`);
      waitingPlayer = socket.id;
      console.log(`[+] User ${socket.id} created and joined room-${currentRoom}`);
      socket.emit('waitingForOpponent');
    }

    // Network Ping/Pong
    socket.on('ping', () => {
      socket.emit('pong');
    });

    // WebRTC Signaling
    socket.on('offer', (data) => {
      socket.to(data.room).emit('offer', data.offer);
    });

    socket.on('answer', (data) => {
      socket.to(data.room).emit('answer', data.answer);
    });

    socket.on('ice-candidate', (data) => {
      socket.to(data.room).emit('ice-candidate', data.candidate);
    });

    // Chess Moves
    socket.on('move', (data) => {
      socket.to(data.room).emit('move', data.move);
    });

    socket.on('disconnect', () => {
      console.log(`[-] User disconnected: ${socket.id}`);
      if (waitingPlayer === socket.id) {
        waitingPlayer = null;
      }
    });
  });

  const PORT = process.env.PORT || 4000;
  // BIND TO 0.0.0.0 for LAN Access
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`=================================`);
    console.log(`🚀 CyberChess Server Running!`);
    console.log(`🌍 Local Access: ${protocol}://localhost:${PORT}`);
    
    // Try to find the local IP for instructions
    const { networkInterfaces } = require('os');
    const nets = networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name]) {
        if (net.family === 'IPv4' && !net.internal) {
          console.log(`📡 LAN Access:   ${protocol}://${net.address}:${PORT}`);
        }
      }
    }
    console.log(`=================================`);
  });
})();
