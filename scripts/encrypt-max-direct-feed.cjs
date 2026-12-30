'use strict';
// Accept a verified full calendar snapshot and the repository's public key.
// Does not require or read any private credential. stdout is ciphertext only.
const crypto=require('node:crypto'),fs=require('node:fs');
const context='Max Planner direct feed v1';
function encrypt(snapshot,recipient){
  if(recipient?.version!==1||recipient.curve!=='P-256'||!['x','y'].every(k=>/^[A-Za-z0-9_-]{43}$/.test(recipient[k]||'')))throw new Error('Invalid recipient public key');
  const peer=Buffer.concat([Buffer.from([4]),Buffer.from(recipient.x,'base64url'),Buffer.from(recipient.y,'base64url')]);
  const ephemeral=crypto.createECDH('prime256v1');ephemeral.generateKeys();
  const shared=ephemeral.computeSecret(peer),salt=crypto.randomBytes(32),iv=crypto.randomBytes(12);
  const key=crypto.hkdfSync('sha256',shared,salt,context,32);
  const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext=Buffer.concat([cipher.update(JSON.stringify(snapshot),'utf8'),cipher.final(),cipher.getAuthTag()]);
  return {version:1,cipher:'P256-HKDF-SHA256-AES-256-GCM',recipient:{x:recipient.x,y:recipient.y},ephemeral:ephemeral.getPublicKey().toString('base64url'),salt:salt.toString('base64url'),iv:iv.toString('base64url'),ciphertext:ciphertext.toString('base64url')};
}
if(require.main===module){
  const input=JSON.parse(fs.readFileSync(0,'utf8'));
  process.stdout.write(JSON.stringify(encrypt(input.snapshot,input.recipient))+'\n');
}
module.exports={encrypt};
