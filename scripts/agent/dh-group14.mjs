// The Diffie-Hellman group the wire check and the program share: RFC 3526, section 3, the 2048-bit MODP group (id 14).
//
// The constant below is copied from the RFC's own hexadecimal value (https://www.rfc-editor.org/rfc/rfc3526.txt), not from
// memory, and it was checked when it was taken: the number is 2048 bits, it is prime, (p-1)/2 is prime so it is a safe prime,
// and 2^((p-1)/2) mod p is 1, so g = 2 generates the subgroup of order (p-1)/2. A mistyped digit would fail all three.
//
// Nothing secret lives here. A group is public by definition; the secrecy of a session comes from the private exponents, which
// are generated per run and never written to a file.
export const MODP_2048 = [
  'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74' +
  '020BBEA63B139B22514A08798E3404DDEF9519B3CD3A431B302B0A6DF25F1437' +
  '4FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED' +
  'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF05' +
  '98DA48361C55D39A69163FA8FD24CF5F83655D23DCA3AD961C62F356208552BB' +
  '9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B' +
  'E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF695581718' +
  '3995497CEA956AE515D2261898FA051015728E5A8AACAA68FFFFFFFFFFFFFFFF'
].join('');

export const GENERATOR = 2;

// The public value each side sends: exactly the modulus length, big-endian, so a reader can see how much crossed the wire.
export const DH_BYTES = 256;
