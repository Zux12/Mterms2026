'use strict';

const {paperLink} = require('./recognition-paper-link');
const PAPER = 'Parameter Optimization of a Sludge Drying Plant for Processing Capability Improvement';
const SOURCE = 'https://doi.org/10.1109/CCSII.2012.6470467';
const CATEGORY = 'Research Editor’s Pick of the Week';
const COLLECTION = 'recognition_owner_proof_20261212';
const BATCH = 'editor-pick-owner-20261212';
const AUTHORS = [
  ['M. Z. Mohamed', 'Mohd Zurix Mohamed'],
  ['M. F. M. Ghazali', 'M. Feizal M. Ghazali'],
  ['S. M. Idrus', 'Sevia Mahdaliza Idrus'],
  ['N. A. Wahab', 'Norhaliza A. Wahab']
];
const OWNER = 'm.zurix@oilandgas.eu.com';

function verificationUrl(token) {
  return 'https://mterm2026-559f9bf571b5.herokuapp.com/api/oilandgas/recognition/owner-letter-check/' + token;
}

function verificationPage(index) {
  const name = AUTHORS[index][1];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Letter check | Oil &amp; Gas</title>
<style>body{max-width:620px;margin:7vh auto;padding:24px;background:#faf8f3;color:#24312c;font:17px/1.6 system-ui}header{font-weight:800;font-size:30px}header b{color:#ee7321}main{background:white;padding:24px;border-top:3px solid #b99652}h1{font:32px Georgia,serif}h2{font:24px Georgia,serif}a{color:#285b44}</style></head>
<body><header>oil &amp; gas<b>.</b></header><main><h1>Letter verification</h1><p>Private editorial test record</p><h2>${name}</h2><p>${PAPER}</p><p>${CATEGORY}</p><p>This QR code matches the personalised test letter. The official programme has issued no award for this test.</p><a href="${SOURCE}" rel="noreferrer">Read the publication</a></main></body></html>`;
}

async function makeLetter(index, token, createdAt) {
  const PDFDocument = require('pdfkit');
  const QRCode = require('qrcode');
  const name = AUTHORS[index][1];
  const url = verificationUrl(token);
  const doc = new PDFDocument({size:'A4', margin:0, info:{
    Title:'Letter of Recognition | ' + name, Author:'Oil & Gas Editorial Team',
    CreationDate:createdAt, ModDate:createdAt
  }});
  const chunks = [];
  const result = new Promise((resolve,reject) => {
    doc.on('data',chunk=>chunks.push(chunk));
    doc.on('end',()=>resolve(Buffer.concat(chunks)));
    doc.on('error',reject);
  });
  const ink='#25322d', gold='#ad8846', orange='#e97026';
  const left=53, width=489;
  function line(y) {doc.save().strokeColor(gold).lineWidth(1).moveTo(left,y).lineTo(542,y).stroke().restore();}
  doc.fillColor(ink).font('Helvetica-Bold').fontSize(38).text('oil & gas',left,48,{continued:true})
    .fillColor(orange).text('.');
  doc.fillColor(ink).font('Helvetica').fontSize(9).text('KNOWLEDGE  •  EXPERTISE  •  EXCHANGE',left,99);
  line(132);
  doc.font('Times-Bold').fontSize(34).text('Letter of Recognition',left,173,{width,align:'center'});
  doc.font('Times-Roman').fontSize(15).text('Presented to',left,257,{width,align:'center'});
  doc.font('Times-Bold').fontSize(27).text(name,left,293,{width,align:'center'});
  doc.font('Times-Roman').fontSize(15).text('In recognition of your contribution as ' +
    (index===0?'lead author':'co-author') + ' of',left,358,{width,align:'center'});
  doc.font('Times-Italic').fontSize(22).text(PAPER,left+12,405,{width:width-24,align:'center'});
  doc.font('Times-Bold').fontSize(18).text(CATEGORY,left,535,{width,align:'center'});
  line(607);
  doc.font('Helvetica-Bold').fontSize(13).text('Oil & Gas Editorial Team',left,648);
  doc.font('Helvetica').fontSize(10).fillColor(ink).text('oilandgas.eu.com',left,672);
  const qr=await QRCode.toBuffer(url,{type:'png',width:560,margin:4,errorCorrectionLevel:'M'});
  doc.image(qr,439,661,{width:104,height:104});
  doc.link(439,661,104,104,url);
  doc.fontSize(9).text('Scan to verify this letter',394,770,{width:148,align:'right'});
  doc.end();
  return result;
}

async function makeMail(index, token, createdAt) {
  const {FROM,TO}=require('./recognition-resend-owner-test');
  if(TO !== OWNER) throw new Error('Owner mailbox mismatch');
  const name=AUTHORS[index][1];
  const readPaper=paperLink(token,SOURCE).url;
  const subject=CATEGORY+' | '+name;
  const text=`Dear ${name},\n\nCongratulations to you and your co-authors. Your paper has been selected as ${CATEGORY}.\n\n${PAPER}\n\nYour personalised A4 Letter of Recognition is attached.\nRead the paper: ${readPaper}\n\nOil & Gas Editorial Team`;
  const html=`<div style="max-width:610px;margin:22px auto;background:white;color:#24302b;font:16px/1.65 Arial,sans-serif"><div style="padding:22px 28px;color:white;background:#24352e;font:bold 32px Georgia,serif">oil &amp; gas<span style="color:#f47724">.</span></div><div style="padding:18px 28px"><p>Dear ${name},</p><p>Congratulations to you and your co-authors. Your paper has been selected as ${CATEGORY}.</p><p style="border-left:4px solid #b9934a;background:#fbf7eb;padding:16px;font:bold 19px Georgia,serif">${PAPER}</p><p>Your personalised A4 Letter of Recognition is attached.</p><p><a href="${readPaper}">Read the paper</a></p><p>Oil &amp; Gas Editorial Team</p></div></div>`;
  const pdf=await makeLetter(index,token,createdAt);
  return {from:FROM,to:[OWNER],subject,html,text,
    attachments:[{filename:'Letter of Recognition.pdf',content:pdf.toString('base64')}]};
}

function assertOwnerOnly(mail) {
  const allowed=new Set(['from','to','subject','html','text','attachments']);
  if(Object.keys(mail).some(key=>!allowed.has(key)) || !Array.isArray(mail.to) ||
      mail.to.length!==1 || mail.to[0]!==OWNER ||
      mail.from!=='Oil & Gas Editorial Team <recognition@oilandgas.eu.com>') {
    throw new Error('Unsafe envelope. Sending stopped.');
  }
}

module.exports={PAPER,SOURCE,CATEGORY,COLLECTION,BATCH,AUTHORS,OWNER,verificationUrl,verificationPage,makeMail,assertOwnerOnly};
