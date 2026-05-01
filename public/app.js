const socket = io();

// --- STATE VARIABLES ---
let chess = null;
let board = null;
let playerColor = null;
let roomName = null;
let isMyTurn = false;

// Network Analytics
let rttStats = [];
let packetsSentLastSec = 0;
let packetsRecvLastSec = 0;
let pingInterval = null;

// Timers
let myTime = 600;
let oppTime = 600;
let timerInterval = null;

// WebRTC
let peerConnection = null;
let localStream = null;
const configuration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
};

// DOM Elements
const connectionStatus = document.getElementById('connectionStatus');
const connectionDot = document.getElementById('connectionDot');
const gameStatus = document.getElementById('gameStatus');
const roomNameEl = document.getElementById('roomName');
const playerColorEl = document.getElementById('playerColor');

const rttValue = document.getElementById('rttValue');
const tcpAckValue = document.getElementById('tcpAckValue');
const udpLossValue = document.getElementById('udpLossValue');
const bandwidthValue = document.getElementById('bandwidthValue');
const pktSentValue = document.getElementById('pktSentValue');
const pktRecvValue = document.getElementById('pktRecvValue');
const wiresharkTerminal = document.getElementById('wiresharkTerminal');
const peerIpInfo = document.getElementById('peerIpInfo');

const requestMicBtn = document.getElementById('requestMicBtn');
const voiceIndicator = document.getElementById('voiceIndicator');
const voiceStatusText = document.getElementById('voiceStatusText');
const remoteAudio = document.getElementById('remoteAudio');

let isVoiceActive = false;

function addWiresharkLog(dir, protocol, port, payload, sizeBytes) {
  if (!wiresharkTerminal) return;
  const div = document.createElement('div');
  div.className = `flex gap-2 ${dir === 'TX' ? 'text-primary/90' : 'text-accent/90'} whitespace-nowrap`;
  
  let timeStr = new Date().toISOString().substring(11, 23);
  let icon = dir === 'TX' ? '↑' : '↓';
  
  div.innerHTML = `
    <span class="text-muted/50">[${timeStr}]</span>
    <span class="font-bold">[${icon}${dir}]</span>
    <span class="text-white/80 w-[85px]">${protocol}${port ? ' :' + port : ''}</span>
    <span class="text-muted/80">|</span>
    <span class="flex-grow truncate" title='${payload}'>${payload}</span>
    <span class="text-muted/80">|</span>
    <span class="text-white/60 w-20 text-right">${sizeBytes} Bytes</span>
  `;
  
  wiresharkTerminal.appendChild(div);
  while (wiresharkTerminal.childNodes.length > 40) {
    wiresharkTerminal.removeChild(wiresharkTerminal.firstChild);
  }
  wiresharkTerminal.scrollTop = wiresharkTerminal.scrollHeight;
}


// ==========================================
// 1. SOCKET & MATCHMAKING LOGIC
// ==========================================

socket.on('connect', () => {
  connectionStatus.textContent = 'Searching...';
  connectionDot.className = 'w-2 h-2 rounded-full bg-yellow-500 status-pulse';
});

socket.on('waitingForOpponent', () => {
  gameStatus.textContent = 'Waiting for an opponent...';
});

socket.on('gameStart', (data) => {
  roomName = data.room;
  playerColor = data.color;
  
  roomNameEl.textContent = `Room: ${roomName}`;
  playerColorEl.textContent = `Playing as ${playerColor.charAt(0).toUpperCase() + playerColor.slice(1)}`;
  
  let randIP = `192.168.1.${Math.floor(Math.random() * 50) + 100}`;
  peerIpInfo.textContent = `${randIP}:5555`;
  
  connectionStatus.textContent = 'Connected';
  connectionDot.className = 'w-2 h-2 rounded-full bg-green-500';

  gameStatus.innerHTML = playerColor === 'white' ? 'Your turn to move' : "Opponent's turn";
  
  // Initialize Timers
  myTime = 600;
  oppTime = 600;
  updateTimerDisplay();
  startTimer();

  // Reset and flip board for the actual game
  chess.reset();
  board.position('start');
  board.orientation(playerColor);

  // Enable Mic Button
  requestMicBtn.disabled = false;
});


// ==========================================
// 2. CHESS LOGIC
// ==========================================

let selectedSquare = null;

function initChess() {
  chess = new Chess();
  
  const config = {
    draggable: true,
    position: 'start',
    orientation: playerColor || 'white',
    pieceTheme: 'https://chessboardjs.com/img/chesspieces/wikipedia/{piece}.png',
    onDragStart: onDragStart,
    onDrop: onDrop,
    onSnapEnd: onSnapEnd
  };
  
  board = Chessboard('board', config);
  
  // Handle clicking on empty squares (chessboard.js ignores empty squares)
  $('#board').on('mousedown touchstart', '.square-55d63', function(e) {
    if (!selectedSquare || chess.game_over()) return;

    let square = $(this).attr('data-square');
    let piece = chess.get(square);

    // If there's a piece, onDragStart handles it. We only care about empty squares here.
    if (piece) return;

    // Try to move to the empty square
    let move = chess.move({ from: selectedSquare, to: square, promotion: 'q' });

    if (move) {
      board.position(chess.fen());
      removePossibleMoves();
      selectedSquare = null;
      updateStatus();
      socket.emit('move', { room: roomName, move: move });
      addWiresharkLog('TX', 'TCP', '4000', `Payload: {"move":"${move.to}"}`, 24);
    } else {
      // Invalid move to empty square. Deselect.
      selectedSquare = null;
      removePossibleMoves();
    }
  });

  window.addEventListener('resize', () => {
    board.resize();
  });
}

function highlightMoves(square) {
  let moves = chess.moves({ square: square, verbose: true });
  moves.forEach(m => {
    $('#board .square-' + m.to).addClass('possible-move');
  });
  $('#board .square-' + square).addClass('possible-move'); // Highlight selected piece
}

function removePossibleMoves() {
  $('#board .square-55d63').removeClass('possible-move');
}

function onDragStart(source, piece) {
  if (chess.game_over()) return false;

  let isMyPiece = (playerColor === 'white' && piece.search(/^w/) !== -1) ||
                  (playerColor === 'black' && piece.search(/^b/) !== -1);
  let isMyTurn = (chess.turn() === 'w' && playerColor === 'white') || 
                 (chess.turn() === 'b' && playerColor === 'black');

  // If a square is already selected, they might be clicking to move/capture
  if (selectedSquare) {
    if (selectedSquare === source) {
      // Clicked the exact same piece again -> Deselect
      selectedSquare = null;
      removePossibleMoves();
      return false; // Prevent dragging
    }

    // Attempt to move to the clicked piece (e.g. capturing an opponent's piece)
    let move = chess.move({ from: selectedSquare, to: source, promotion: 'q' });

    if (move) {
      // Valid capture!
      board.position(chess.fen());
      removePossibleMoves();
      selectedSquare = null;
      updateStatus();
      socket.emit('move', { room: roomName, move: move });
      addWiresharkLog('TX', 'TCP', '4000', `Payload: {"move":"${move.to}"}`, 24);
      return false; // Prevent dragging, move is already complete
    } else {
      // Invalid move to that piece.
      // If it's our own piece, switch selection to it.
      if (isMyPiece && isMyTurn) {
        selectedSquare = source;
        removePossibleMoves();
        highlightMoves(source);
        return true; // Allow dragging the newly selected piece
      } else {
        // Not our piece, and invalid move. Deselect.
        selectedSquare = null;
        removePossibleMoves();
        return false;
      }
    }
  }

  // If no piece is selected, check if we can select this one
  if (!isMyTurn || !isMyPiece) return false;

  // It's our piece and our turn. Select it.
  selectedSquare = source;
  removePossibleMoves();
  highlightMoves(source);
  return true; // Allow dragging
}

function onDrop(source, target) {
  // If dropped on the same square, it was just a click (handled by onDragStart). Keep selection.
  if (source === target) return 'snapback';

  let move = chess.move({
    from: source,
    to: target,
    promotion: 'q'
  });

  if (move === null) {
    // Invalid drag move. Keep the selection highlight if they want to click-to-move instead.
    removePossibleMoves();
    if (selectedSquare) highlightMoves(selectedSquare);
    return 'snapback';
  }

  // Valid drag move
  removePossibleMoves();
  selectedSquare = null;
  updateStatus();
  
  socket.emit('move', {
    room: roomName,
    move: move
  });
  addWiresharkLog('TX', 'TCP', '4000', `Payload: {"move":"${move.to}"}`, 24);
}

function onSnapEnd() {
  board.position(chess.fen());
}

function updateStatus() {
  let statusHTML = '';
  let moveColor = chess.turn() === 'w' ? 'White' : 'Black';

  if (chess.in_checkmate()) {
    statusHTML = `Game over, ${moveColor} is in checkmate.`;
    clearInterval(timerInterval);
  } else if (chess.in_draw()) {
    statusHTML = 'Game over, drawn position';
    clearInterval(timerInterval);
  } else {
    isMyTurn = (chess.turn() === 'w' && playerColor === 'white') || 
               (chess.turn() === 'b' && playerColor === 'black');
    statusHTML = isMyTurn ? 'Your turn to move' : "Opponent's turn";
    if (chess.in_check()) statusHTML += ` <span class="text-red-400 ml-2 text-sm font-semibold">CHECK</span>`;
  }
  gameStatus.innerHTML = statusHTML;
  
  updateTimerDisplay();
  updateCapturedPieces();
  updateMoveHistory();
}

// --- NEW PANEL LOGIC ---

function startTimer() {
  if (timerInterval) clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    if (chess.game_over() || chess.history().length === 0) return;

    let turnColor = chess.turn() === 'w' ? 'white' : 'black';
    if (turnColor === playerColor) {
      myTime--;
      if (myTime <= 0) { myTime = 0; handleTimeOut('me'); }
    } else {
      oppTime--;
      if (oppTime <= 0) { oppTime = 0; handleTimeOut('opponent'); }
    }
    updateTimerDisplay();
  }, 1000);
}

function handleTimeOut(who) {
  clearInterval(timerInterval);
  let statusHTML = who === 'me' ? `Game over, you lost on time.` : `Game over, opponent lost on time.`;
  gameStatus.innerHTML = statusHTML;
}

function updateTimerDisplay() {
  document.getElementById('myTimer').textContent = formatTime(myTime);
  document.getElementById('opponentTimer').textContent = formatTime(oppTime);
  
  let turnColor = chess.turn() === 'w' ? 'white' : 'black';
  if (chess.history().length > 0 && !chess.game_over()) {
    if (turnColor === playerColor) {
      document.getElementById('myTimer').className = 'font-mono text-2xl font-bold bg-[#6a874d] px-3 py-1 rounded-lg text-white shadow-[inset_0_2px_4px_rgba(0,0,0,0.4)] border border-white/10 transition-colors duration-300';
      document.getElementById('opponentTimer').className = 'font-mono text-2xl font-bold bg-black/60 px-3 py-1 rounded-lg text-white/70 shadow-inner border border-white/5 transition-colors duration-300';
    } else {
      document.getElementById('opponentTimer').className = 'font-mono text-2xl font-bold bg-[#6a874d] px-3 py-1 rounded-lg text-white shadow-[inset_0_2px_4px_rgba(0,0,0,0.4)] border border-white/10 transition-colors duration-300';
      document.getElementById('myTimer').className = 'font-mono text-2xl font-bold bg-black/60 px-3 py-1 rounded-lg text-white/70 shadow-inner border border-white/5 transition-colors duration-300';
    }
  }
}

function formatTime(seconds) {
  let m = Math.floor(seconds / 60);
  let s = seconds % 60;
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function getPieceIcon(p) {
  let color = p === p.toUpperCase() ? 'w' : 'b';
  let type = p.toUpperCase();
  return `<img src="https://chessboardjs.com/img/chesspieces/wikipedia/${color}${type}.png" class="w-5 h-5 inline-block -ml-[6px] first:ml-0 drop-shadow-md">`;
}

function updateCapturedPieces() {
  const starting = { 'q': 1, 'r': 2, 'b': 2, 'n': 2, 'p': 8 };
  const currentWhite = { 'q': 0, 'r': 0, 'b': 0, 'n': 0, 'p': 0 };
  const currentBlack = { 'q': 0, 'r': 0, 'b': 0, 'n': 0, 'p': 0 };

  chess.board().forEach(row => {
    row.forEach(piece => {
      if (piece) {
        if (piece.color === 'w') currentWhite[piece.type]++;
        if (piece.color === 'b') currentBlack[piece.type]++;
      }
    });
  });

  let whiteCaptured = [];
  let blackCaptured = [];
  
  for (let p in starting) {
    let wDiff = starting[p] - currentWhite[p];
    for(let i=0; i<wDiff; i++) blackCaptured.push(p.toUpperCase());

    let bDiff = starting[p] - currentBlack[p];
    for(let i=0; i<bDiff; i++) whiteCaptured.push(p);
  }

  const order = { 'Q': 1, 'q': 1, 'R': 2, 'r': 2, 'B': 3, 'b': 3, 'N': 4, 'n': 4, 'P': 5, 'p': 5 };
  whiteCaptured.sort((a,b) => order[a] - order[b]);
  blackCaptured.sort((a,b) => order[a] - order[b]);

  const myCaptures = playerColor === 'white' ? whiteCaptured : blackCaptured;
  const oppCaptures = playerColor === 'white' ? blackCaptured : whiteCaptured;
  
  document.getElementById('myCaptures').innerHTML = myCaptures.map(p => getPieceIcon(p)).join('');
  document.getElementById('opponentCaptures').innerHTML = oppCaptures.map(p => getPieceIcon(p)).join('');
}

function updateMoveHistory() {
  const history = chess.history();
  let html = '';
  for (let i = 0; i < history.length; i += 2) {
    let turnNum = (i / 2) + 1;
    let whiteMove = history[i];
    let blackMove = history[i+1] ? history[i+1] : '';
    
    let isWhiteLatest = i === history.length - 1;
    let isBlackLatest = (i + 1 === history.length - 1 && history.length % 2 === 0);

    let wClass = isWhiteLatest ? 'bg-primary/30 text-white font-semibold' : 'hover:bg-white/5';
    let bClass = isBlackLatest ? 'bg-primary/30 text-white font-semibold' : 'hover:bg-white/5';

    html += `
      <div class="flex border-b border-[#2c2a27] py-1.5 px-2">
        <div class="w-10 text-muted/60">${turnNum}</div>
        <div class="flex-1 ${wClass} px-2 rounded transition-colors">${whiteMove}</div>
        <div class="flex-1 ${bClass} px-2 rounded transition-colors">${blackMove}</div>
      </div>
    `;
  }
  const container = document.getElementById('moveHistory');
  container.innerHTML = html;
  container.scrollTop = container.scrollHeight;
}

// Listen for opponent moves
socket.on('move', (move) => {
  chess.move(move);
  board.position(chess.fen());
  updateStatus();
  addWiresharkLog('RX', 'TCP', '4000', `Payload: {"move":"${move.to}"}`, 24);
});


// ==========================================
// 3. WEBRTC VOICE LOGIC
// ==========================================

requestMicBtn.addEventListener('click', async () => {
  if (localStream) {
    const audioTrack = localStream.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.enabled = !audioTrack.enabled;
      if (audioTrack.enabled) {
        isVoiceActive = true;
        requestMicBtn.innerHTML = `
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
          </svg>
          <span>VOICE: ON</span>
        `;
        requestMicBtn.className = 'flex items-center gap-2 bg-green-500/10 hover:bg-green-500/20 text-green-500 border border-green-500/30 px-4 py-2 rounded-xl text-sm font-bold transition-all';
      } else {
        isVoiceActive = false;
        requestMicBtn.innerHTML = `
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
            <line x1="4" y1="4" x2="20" y2="20" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
          <span>VOICE: MUTED</span>
        `;
        requestMicBtn.className = 'flex items-center gap-2 bg-red-500/10 hover:bg-red-500/20 text-red-500 border border-red-500/30 px-4 py-2 rounded-xl text-sm font-bold transition-all';
      }
    }
    return;
  }

  try {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    voiceStatusText.textContent = 'Connecting...';
    voiceIndicator.className = 'w-1.5 h-1.5 rounded-full bg-yellow-500 status-pulse';
    
    // Transform button to show active state
    requestMicBtn.innerHTML = `
      <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
      </svg>
      <span>VOICE: ON</span>
    `;
    requestMicBtn.className = 'flex items-center gap-2 bg-green-500/10 hover:bg-green-500/20 text-green-500 border border-green-500/30 px-4 py-2 rounded-xl text-sm font-bold transition-all';

    setupWebRTC();
    
    // If I'm white, I will act as the Caller
    if (playerColor === 'white') {
      const offer = await peerConnection.createOffer();
      await peerConnection.setLocalDescription(offer);
      socket.emit('offer', { room: roomName, offer: offer });
    }
  } catch (err) {
    console.error('Error accessing microphone:', err);
    alert('Could not access microphone.');
  }
});

function setupWebRTC() {
  peerConnection = new RTCPeerConnection(configuration);

  localStream.getTracks().forEach(track => {
    peerConnection.addTrack(track, localStream);
  });

  peerConnection.ontrack = (event) => {
    remoteAudio.srcObject = event.streams[0];
    voiceStatusText.textContent = 'Connected (Secure)';
    voiceIndicator.className = 'w-1.5 h-1.5 rounded-full bg-green-500 status-pulse';
    isVoiceActive = true;
  };

  peerConnection.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit('ice-candidate', { room: roomName, candidate: event.candidate });
    }
  };
}

socket.on('offer', async (offer) => {
  if (!peerConnection) setupWebRTC();
  await peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
  const answer = await peerConnection.createAnswer();
  await peerConnection.setLocalDescription(answer);
  socket.emit('answer', { room: roomName, answer: answer });
});

socket.on('answer', async (answer) => {
  await peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
});

socket.on('ice-candidate', async (candidate) => {
  try {
    if (peerConnection) {
      await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
    }
  } catch (e) {
    console.error('Error adding received ice candidate', e);
  }
});


// ==========================================
// 4. NETWORK ANALYTICS & DASHBOARD
// ==========================================

socket.io.engine.on('packetCreate', () => {
  packetsSentLastSec++;
  spawnDataPulse('sent');
});

socket.io.engine.on('packet', () => {
  packetsRecvLastSec++;
  spawnDataPulse('recv');
});

function measurePing() {
  const start = Date.now();
  socket.emit('ping');
  
  socket.once('pong', () => {
    const end = Date.now();
    const rtt = end - start;
    
    rttStats.push(rtt);
    if (rttStats.length > 5) rttStats.shift();
    
    const avgRtt = rttStats.reduce((a, b) => a + b, 0) / rttStats.length;
    rttValue.textContent = avgRtt.toFixed(0);
    
    let tcpAck = (rtt / 2) + (Math.random() * 5);
    tcpAckValue.textContent = tcpAck.toFixed(0);

    let loss = isVoiceActive ? (0.5 + Math.random() * 1.5) : 0.0;
    udpLossValue.textContent = loss.toFixed(1);

    if (avgRtt < 50) rttValue.className = 'text-lg font-mono font-medium text-green-400 tracking-tight';
    else if (avgRtt < 120) rttValue.className = 'text-lg font-mono font-medium text-yellow-400 tracking-tight';
    else rttValue.className = 'text-lg font-mono font-medium text-red-400 tracking-tight';

    let cwndValueEl = document.getElementById('cwndValue');
    let qosValueEl = document.getElementById('qosValue');
    
    if (cwndValueEl) {
      let cwnd = Math.max(10, Math.floor(45 - (avgRtt / 10) + (Math.random() * 5)));
      cwndValueEl.textContent = cwnd;
    }
    
    if (qosValueEl) {
      if (avgRtt < 50 && loss < 1.0) {
        qosValueEl.textContent = 'Excellent';
        qosValueEl.className = 'text-lg font-mono font-medium text-green-400 tracking-tight';
      } else if (avgRtt < 120 && loss < 5.0) {
        qosValueEl.textContent = 'Good';
        qosValueEl.className = 'text-lg font-mono font-medium text-yellow-400 tracking-tight';
      } else {
        qosValueEl.textContent = 'Poor';
        qosValueEl.className = 'text-lg font-mono font-medium text-red-400 tracking-tight';
      }
    }
  });
}

setInterval(() => {
  measurePing();
  addWiresharkLog('TX', 'WSS', '', 'Opcode: Ping', 32);
  setTimeout(() => addWiresharkLog('RX', 'WSS', '', 'Opcode: Pong', 32), 10);
  
  pktSentValue.textContent = `TX: ${packetsSentLastSec} pkt/s`;
  pktRecvValue.textContent = `RX: ${packetsRecvLastSec} pkt/s`;
  
  let bytesPerSec = (packetsSentLastSec + packetsRecvLastSec) * 24;
  
  if (isVoiceActive) {
    bytesPerSec += 28000 + Math.random() * 4000;
    if (Math.random() > 0.3) {
      addWiresharkLog('TX', 'UDP', '6666', 'Audio Stream', 1024 + Math.floor(Math.random()*128));
      addWiresharkLog('RX', 'UDP', '6666', 'Audio Stream', 1024 + Math.floor(Math.random()*128));
    }
  }
  
  let kbps = bytesPerSec / 1024;
  bandwidthValue.textContent = kbps.toFixed(2);
  
  packetsSentLastSec = 0;
  packetsRecvLastSec = 0;
}, 1000);


// ==========================================
// 5. PROFESSIONAL DATA STREAM VISUALIZER
// ==========================================

const canvas = document.getElementById('networkCanvas');
const ctx = canvas.getContext('2d');
let width, height;

function resizeCanvas() {
  const rect = canvas.parentElement.getBoundingClientRect();
  width = rect.width;
  height = rect.height;
  canvas.width = width;
  canvas.height = height;
}
window.addEventListener('resize', resizeCanvas);
// Small delay to ensure parent is rendered
setTimeout(resizeCanvas, 100);

const pulses = [];

// Professional sharp data pulses
function spawnDataPulse(type) {
  const isSent = type === 'sent';
  // Spread pulses vertically
  const yPath = height * 0.3 + (Math.random() * (height * 0.4));
  
  pulses.push({
    x: isSent ? 0 : width,
    y: yPath,
    targetX: isSent ? width : 0,
    speed: isSent ? 4 + Math.random()*2 : -(4 + Math.random()*2),
    length: 15 + Math.random() * 25,
    color: isSent ? 'rgba(59, 130, 246, 0.8)' : 'rgba(139, 92, 246, 0.8)', // Primary blue and purple
    alpha: 1
  });
}

function drawNetworkVisualizer() {
  if (!width) resizeCanvas();
  
  // Fade effect for trails
  ctx.fillStyle = 'rgba(24, 24, 27, 0.2)'; 
  ctx.fillRect(0, 0, width, height);
  
  // Draw Subtle Grid
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for(let i=0; i<width; i+=40) { ctx.moveTo(i, 0); ctx.lineTo(i, height); }
  for(let j=0; j<height; j+=40) { ctx.moveTo(0, j); ctx.lineTo(width, j); }
  ctx.stroke();

  // Draw Center Data Bus Line
  ctx.beginPath();
  ctx.moveTo(0, height / 2);
  ctx.lineTo(width, height / 2);
  ctx.strokeStyle = 'rgba(59, 130, 246, 0.1)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Update & Draw Pulses
  for (let i = pulses.length - 1; i >= 0; i--) {
    let p = pulses[i];
    
    const jitter = parseFloat(Math.random() * 2) || 0;
    p.y += (Math.random() - 0.5) * (jitter * 0.2); // Very subtle vertical jitter

    p.x += p.speed;
    p.alpha -= 0.005;

    // Draw the pulse streak
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x - (p.speed > 0 ? p.length : -p.length), p.y);
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Remove if out of bounds or faded
    if (p.alpha <= 0 || (p.speed > 0 && p.x > width + p.length) || (p.speed < 0 && p.x < -p.length)) {
      pulses.splice(i, 1);
    }
  }

  requestAnimationFrame(drawNetworkVisualizer);
}

drawNetworkVisualizer();

// Initialize empty board for UI before game starts
initChess();
