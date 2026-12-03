// Every reply is bound to a fresh challenge supplied by the recipient.
export async function channelKey(secret) {
  if (!/^[0-9a-f]{64}$/.test(secret)) throw Error('Invalid pairing key');
  return crypto.subtle.importKey('raw', Uint8Array.from(secret.match(/../g), x => parseInt(x, 16)), 'AES-GCM', false, ['encrypt','decrypt']);
}
export async function encryptMessage(key, context, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData:new TextEncoder().encode(context)}, key, new TextEncoder().encode(JSON.stringify(value)));
  return {iv:btoa(String.fromCharCode(...iv)), data:btoa(Array.from(new Uint8Array(data), x=>String.fromCharCode(x)).join(''))};
}
export async function decryptMessage(key, context, message) {
  const bytes = value => Uint8Array.from(atob(value), c=>c.charCodeAt(0));
  const data = await crypto.subtle.decrypt({name:'AES-GCM', iv:bytes(message.iv), additionalData:new TextEncoder().encode(context)}, key, bytes(message.data));
  return JSON.parse(new TextDecoder().decode(data));
}
