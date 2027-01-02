'use strict';
// Existing pinned production dependencies; lazy import keeps other services isolated.
// This renderer accepts only specimens. No signing, issuance, or real reference.
async function renderSpecimen(s,deps={}){
 if(s?.specimen!==true||s.reference!=='SPECIMEN — NO VALID REFERENCE'||s.recipient!=='RECIPIENT NAME')throw Error('Only watermarked specimen rendering is enabled');
 const PDFDocument=deps.PDFDocument||require('pdfkit'),QRCode=deps.QRCode||require('qrcode'),logo=deps.logo||Buffer.from(require('./certificate-ignite-brand'),'base64');
 const qr=await QRCode.toBuffer(s.verificationPayload,{type:'png',width:300,margin:4,errorCorrectionLevel:'M',color:{dark:'#172b35',light:'#ffffff'}});
 const doc=new PDFDocument({size:'A4',layout:'landscape',margin:0,info:{Title:'BIRT Lab Talk Series 2027 — SPECIMEN',Author:'BIRT Lab',Subject:'Non-valid certificate template'}});
 const result=new Promise((resolve,reject)=>{const chunks=[];doc.on('data',x=>chunks.push(x));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject);});
 const W=doc.page.width,H=doc.page.height,ink='#173746',muted='#60747c',accent=s.accent;
 // Fixed geometry, single page, safe bounded text. Native output is A4 landscape.
 doc.rect(0,0,W,H).fill('#ffffff');doc.rect(0,0,16,H).fill(accent);doc.rect(W-16,0,16,H).fill(accent);
 doc.rect(30,30,W-60,H-60).lineWidth(1.5).stroke(accent);doc.rect(37,37,W-74,H-74).lineWidth(.5).stroke('#c8d4d5');
 doc.save().opacity(.075).rotate(-24,{origin:[W/2,H/2]}).font('Helvetica-Bold').fontSize(84).fillColor(accent).text('SPECIMEN',0,H/2-48,{width:W,align:'center',lineBreak:false}).restore();
 function center(v,y,size,font='Helvetica',color=ink){doc.font(font).fontSize(size).fillColor(color).text(v,65,y,{width:W-130,align:'center',lineBreak:false});}
 center('BIRT LAB',65,28,'Helvetica-Bold',accent);center('Bioengineering & Integrated Regenerative Technologies',98,10,'Helvetica',muted);
 center('TALK SERIES 2027',124,12,'Helvetica-Bold',accent);doc.moveTo(W/2-72,148).lineTo(W/2+72,148).lineWidth(1.2).stroke(accent);
 center(s.title,169,35,'Times-Roman');center('This specimen is presented to',223,13,'Helvetica',muted);center(s.recipient,254,33,'Helvetica-Bold',accent);center(s.line,307,13);center(s.session,340,18,'Helvetica-Bold');center(s.date+'  |  Online via Microsoft Teams',370,12);center('Main speaker: '+s.speaker,392,12);
 const rowY=450;doc.moveTo(78,rowY+21).lineTo(295,rowY+21).stroke('#8c9da2');doc.font('Helvetica').fontSize(10).fillColor(muted).text('Authorised signatory pending',78,rowY+29,{width:217,align:'center',lineBreak:false});doc.font('Helvetica-Bold').fontSize(10).fillColor(accent).text('UNSIGNED SPECIMEN',78,rowY+43,{width:217,align:'center',lineBreak:false});
 doc.image(qr,W-171,rowY-10,{fit:[68,68],align:'center',valign:'center'});doc.font('Helvetica').fontSize(8).fillColor(muted).text('Specimen QR only',W-190,rowY+62,{width:106,align:'center',lineBreak:false});
 doc.font('Helvetica-Bold').fontSize(10).fillColor(accent).text('NOT A VALID CERTIFICATE',W/2-140,rowY+4,{width:280,align:'center',lineBreak:false});doc.font('Helvetica').fontSize(8).fillColor(muted).text(s.reference,W/2-140,rowY+20,{width:280,align:'center',lineBreak:false});doc.font('Helvetica').fontSize(8).text('Powered by',W/2-70,rowY+37,{width:140,align:'center',lineBreak:false});doc.image(logo,W/2-36,rowY+49,{fit:[72,24],align:'center',valign:'center'});
 doc.end();return result;
}
module.exports={renderSpecimen};
