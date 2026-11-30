'use strict';

const { createAppServer } = require('./app');

const PORT = Number(process.env.PORT || 3405);
const HOST = process.env.HOST || '127.0.0.1';

const { server } = createAppServer();

server.listen(PORT, HOST, () => {
  const urlHost = HOST === '0.0.0.0' ? 'pdfbite.local' : HOST;
  const portSuffix = PORT === 80 ? '' : `:${PORT}`;
  console.log(`PDFBite Static Server (Zero-npm) running at http://${urlHost}${portSuffix}`);
  console.log('100% Local Processing — Files never leave your browser.');
});
