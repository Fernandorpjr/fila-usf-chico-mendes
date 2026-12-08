const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const WebcamScanner = require('../public/webcam-scanner');

function criarBufferRgbaUniforme(width, height, r, g, b) {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    buf[idx] = r;
    buf[idx + 1] = g;
    buf[idx + 2] = b;
    buf[idx + 3] = 255;
  }
  return buf;
}

function criarBufferTextoNitido(width, height) {
  const buf = criarBufferRgbaUniforme(width, height, 235, 235, 235);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((x % 3 === 0) && (y % 4 !== 0)) {
        const idx = (y * width + x) * 4;
        buf[idx] = 20;
        buf[idx + 1] = 20;
        buf[idx + 2] = 20;
      }
    }
  }
  return buf;
}

test('WebcamScanner.avaliarQualidadePixels diagnostica imagem escura, estourada, desfocada e nítida', () => {
  const escura = criarBufferRgbaUniforme(20, 20, 20, 20, 20);
  const resEscura = WebcamScanner.avaliarQualidadePixels(escura, 20, 20);
  assert.equal(resEscura.status, 'escuro');
  assert.ok(resEscura.brilho < 55);

  const estourada = criarBufferRgbaUniforme(20, 20, 248, 248, 248);
  const resEstourada = WebcamScanner.avaliarQualidadePixels(estourada, 20, 20);
  assert.equal(resEstourada.status, 'estourado');
  assert.ok(resEstourada.brilho > 225);

  const desfocada = criarBufferRgbaUniforme(20, 20, 160, 160, 160);
  const resDesfocada = WebcamScanner.avaliarQualidadePixels(desfocada, 20, 20);
  assert.equal(resDesfocada.status, 'tremido');
  assert.ok(resDesfocada.nitidez < 9);

  const nitida = criarBufferTextoNitido(24, 24);
  const resNitida = WebcamScanner.avaliarQualidadePixels(nitida, 24, 24);
  assert.equal(resNitida.status, 'ok');
  assert.ok(resNitida.nitidez >= 9);
});

test('WebcamScanner.calcularDimensoesCaptura respeita rotação 0°/90°/180°/270° e limite maxDim', () => {
  const normal = WebcamScanner.calcularDimensoesCaptura(1920, 1080, 0, 1600);
  assert.deepEqual({ drawW: normal.drawW, drawH: normal.drawH, canvasW: normal.canvasW, canvasH: normal.canvasH, swapped: normal.swapped }, {
    drawW: 1600,
    drawH: 900,
    canvasW: 1600,
    canvasH: 900,
    swapped: false
  });

  const rot90 = WebcamScanner.calcularDimensoesCaptura(1920, 1080, 90, 1600);
  assert.deepEqual({ drawW: rot90.drawW, drawH: rot90.drawH, canvasW: rot90.canvasW, canvasH: rot90.canvasH, swapped: rot90.swapped }, {
    drawW: 1600,
    drawH: 900,
    canvasW: 900,
    canvasH: 1600,
    swapped: true
  });

  const rot180 = WebcamScanner.calcularDimensoesCaptura(1280, 720, 180, 1600);
  assert.equal(rot180.canvasW, 1280);
  assert.equal(rot180.canvasH, 720);
  assert.equal(rot180.swapped, false);

  const rot270 = WebcamScanner.calcularDimensoesCaptura(1280, 720, 270, 1600);
  assert.equal(rot270.canvasW, 720);
  assert.equal(rot270.canvasH, 1280);
  assert.equal(rot270.swapped, true);
});

test('WebcamScanner.formatarErroWebcam traduz erros comuns de permissão, hardware e uso simultâneo', () => {
  assert.match(WebcamScanner.formatarErroWebcam({ name: 'NotAllowedError' }), /Permissão da webcam negada/i);
  assert.match(WebcamScanner.formatarErroWebcam({ name: 'NotFoundError' }), /Nenhuma webcam encontrada/i);
  assert.match(WebcamScanner.formatarErroWebcam({ name: 'NotReadableError' }), /ocupada por outro programa/i);
  assert.match(WebcamScanner.formatarErroWebcam({ name: 'OverconstrainedError' }), /resolução escolhida/i);
  assert.match(WebcamScanner.formatarErroWebcam({ name: 'INSECURE_CONTEXT' }), /HTTPS ou localhost/i);
});

test('Webcam USB integrada na Prévia Regulação (Segunda Tela), Devoluções, Leitor Médico e Prévia de Documentos', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const regJs = fs.readFileSync(path.join(ROOT, 'public', 'regulacao-sisreg.js'), 'utf8');
  const prevJs = fs.readFileSync(path.join(ROOT, 'public', 'receitas-previa.js'), 'utf8');
  const wcJs = fs.readFileSync(path.join(ROOT, 'public', 'webcam-scanner.js'), 'utf8');

  assert.equal(indexHtml.includes('<script src="webcam-scanner.js?v=1.0"></script>'), true);
  assert.equal(indexHtml.includes('id="sm-btn-webcam"'), true);
  assert.equal(indexHtml.includes('id="pr-btn-webcam-scanner"'), true);

  assert.equal(regJs.includes('id="sisreg-btn-webcam"'), true);
  assert.equal(regJs.includes('id="dev-btn-webcam"'), true);
  assert.equal(regJs.includes('window.abrirWebcamCopilotoSisreg = abrirWebcamCopilotoSisreg;'), true);
  assert.equal(regJs.includes('window.abrirWebcamDevolucaoSisreg = abrirWebcamDevolucaoSisreg;'), true);
  assert.equal(regJs.includes('window.abrirWebcamModalSisregMedico = abrirWebcamModalSisregMedico;'), true);
  assert.equal(regJs.includes('if (window.WebcamScanner) window.WebcamScanner.fechar();'), true);

  assert.equal(prevJs.includes('function abrirWebcamScannerPrevia()'), true);
  assert.equal(prevJs.includes('window.abrirWebcamScannerPrevia = abrirWebcamScannerPrevia;'), true);
  assert.equal(prevJs.includes('if (window.WebcamScanner) window.WebcamScanner.fechar();'), true);

  assert.equal(wcJs.includes('navigator.mediaDevices.enumerateDevices'), true);
  assert.equal(wcJs.includes('navigator.mediaDevices.getUserMedia'), true);
  assert.equal(wcJs.includes('contrast(1.18) brightness(1.04)'), true);
  assert.equal(wcJs.includes('id="wc-device-select"'), true);
  assert.equal(wcJs.includes('id="wc-res-select"'), true);
  assert.equal(wcJs.includes('id="wc-quality-badge"'), true);
});
