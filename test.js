const Chess = require('chess.js').Chess;
const chess1 = new Chess();
const move1 = chess1.move({ from: 'e2', to: 'e4' });
console.log("Move 1:", move1);

const chess2 = new Chess();
const move2 = chess2.move(move1);
console.log("Move 2:", move2);
