// Round-2 regressions: every shape from the reviewer's hostile probe (p2r1-probe-hostile), end to end through
// redact() and search(). Known, DISCLOSED limitation (not tested as fixed): secrets written as prose
// ("the admin password is ...").
import test from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../../packages/project-intelligence/redact.js';
import { buildIndex } from '../../packages/project-intelligence/index-builder.js';
import { classifyPath } from '../../packages/project-intelligence/discovery.js';

const SHAPES = [
 ['json_arr_of_secrets','.json','{"tokens": ["Zq8vLm2Xr9TpQw41","Aa7bBb6cCc5dDd4e"]}','Zq8vLm2Xr9TpQw41'],
 ['yaml_block_scalar','.yaml','api_key: |\n  Zq8vLm2Xr9TpQw41longvalue\n  more','Zq8vLm2Xr9TpQw41'],
 ['yaml_next_line','.yaml','password:\n  correcthorsebattery','correcthorsebattery'],
 ['json_split_line','.json','{\n "password"\n   : "hunter2hunter2"}','hunter2hunter2'],
 ['js_concat_split','.js','const key = "Zq8vLm2X" +\n  "r9TpQw41abcd";','Zq8vLm2X'],
 ['md_fenced','.md','```\nexport API_TOKEN=abcdEFGH12345678\n```','abcdEFGH12345678'],
 ['md_prose','.md','The admin password is Tr0ub4dor&3xyz for prod','Tr0ub4dor'],
 ['comment_js','.js','// temp: password = "hunter2hunter2"','hunter2hunter2'],
 ['comment_py','.py','# token: Zq8vLm2Xr9TpQw41','Zq8vLm2Xr9TpQw41'],
 ['base64_blob_bare','.js','const blob = "dGhpcyBpcyBhIHNlY3JldCBibG9iIHdpdGggbG90cyBvZiBkYXRh";','dGhpcyBpcyBhIHNlY3JldCBibG9i'],
 ['base64_nodigit','.txt','Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4','Zm9vYmFyYmF6'],
 ['hex_key_bare','.js','const k = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";','9f86d081884c7d659a2f'],
 ['unicode_key_ar','.json','{"كلمة_السر": "hunter2hunter2"}','hunter2hunter2'],
 ['unicode_key_pw_ar','.env.txt','كلمة السر = SuperSecret99','SuperSecret99'],
 ['fullwidth_colon','.yaml','password：hunter2hunter2','hunter2hunter2'],
 ['single_char_pw','.js','const password = "abc";','"abc"'],
 ['3char_pw_yaml','.yaml','password: xyz','xyz'],
 ['db_url_noscheme_pw','.js','const dsn = "host=db user=admin password=S3cr3tPassw0rd dbname=x";','S3cr3tPassw0rd'],
 ['jdbc','.properties','spring.datasource.url=jdbc:mysql://h/db?user=a&password=Sup3rS3cretValue','Sup3rS3cretValue'],
 ['curl_header','.sh','curl -H "X-Api-Key: abcd1234efgh5678ijkl" https://x','abcd1234efgh5678ijkl'],
 ['curl_u','.sh','curl -u admin:Sup3rS3cretValue https://x','Sup3rS3cretValue'],
 ['export_quoted_space','.sh','export SECRET="two words here"','two words here'],
 ['env_in_js_obj_nested','.js','const c={auth:{pw:"Zq8vLm2Xr9TpQw41"}};','Zq8vLm2Xr9TpQw41'],
 ['client_secret','.json','{"client_secret":"Zq8vLm2Xr9TpQw41"}','Zq8vLm2Xr9TpQw41'],
 ['google_oauth_refresh','.json','{"refresh_token":"1//0gAbCdEfGhIjKlMnOpQrStUvWxYz"}','1//0gAbCdEf'],
 ['pem_one_line_escaped','.json','{"key":"-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBg\\n-----END PRIVATE KEY-----\\n"}','MIIEvQIBADANBg'],
 ['pem_no_end','.txt','-----BEGIN PRIVATE KEY-----\nAAAA1111\nBBBB2222\nfunction after(){}','AAAA1111'],
 ['openssh_key','.txt','-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----','b3BlbnNzaC1rZXk'],
 ['twilio_sid_token','.js','const t="SK0123456789abcdef0123456789abcdef";','SK0123456789abcdef0123'],
 ['sendgrid','.js','const x="SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";','abcdefghijklmnopqrstuv'],
 ['azure_conn','.js','const c="DefaultEndpointsProtocol=https;AccountName=a;AccountKey=Zq8vLm2Xr9TpQw41Zq8vLm2Xr9TpQw41==;";','Zq8vLm2Xr9TpQw41Zq8v'],
 ['gh_token_classic','.js','const g="ghp_abcdefghijklmnopqrstuvwxyz0123456789";','ghp_abcdefghij'],
 ['crlf_pw','.yaml','password: hunter2hunter2\r\nx: 1','hunter2hunter2'],
 ['tab_sep','.env.txt','PASSWORD\thunter2hunter2','hunter2hunter2'],
 ['pw_with_quote_inside','.js',`const password = 'it\\'s-S3cr3tPassw0rd';`,'S3cr3tPassw0rd'],
 ['pw_with_comma','.json','{"password": "abc,def,Zq8vLm2X"}','Zq8vLm2X'],
 ['unquoted_env_with_hash','.env.txt','SECRET=Zq8vLm2Xr9TpQw41#x','Zq8vLm2Xr9TpQw41'],
];
test('round 2: hostile secret shapes never survive redact() or search(); line count preserved', () => {
  for (const [name, ext, text, secret] of SHAPES) {
    if (name === 'md_prose') continue; // disclosed limitation
    const r = redact(text, { ext });
    assert.ok(!r.text.includes(secret), `${name}: redact() leaked`);
    assert.equal(r.text.split('\n').length, text.split('\n').length, `${name}: line count changed`);
    const ix = buildIndex([{ path: `f${ext}`, text, ext, hash: 'h' }]);
    const word = (secret.match(/[A-Za-z0-9]{6,}/) || [secret])[0];
    for (const q of [word, secret.slice(0, 8), 'password', 'secret', 'token', 'key']) {
      const dump = JSON.stringify(ix.search(q, { contextLines: 10 }).hits);
      assert.ok(!dump.includes(secret) && !dump.includes(word), `${name}: search("${q}") leaked`);
    }
  }
});

test('round 2: prose passwords are a disclosed limitation', () => {
  assert.equal(redact('The admin password is Tr0ub4dor&3xyz for prod', { ext: '.md' }).text.includes('Tr0ub4dor'), true);
});

test('round 2: more secret files are never read (incl. backups of secret files)', () => {
  for (const p of ['.pgpass', '.vault-token', 'gcloud/application_default_credentials.json', 'prod.tfvars', 'terraform.tfvars', 'values.secret.yaml', '.secret', 'wp-config.php', 'id_rsa.bak', '.env.old', 'keys/id_ed25519.orig', 'config/secrets.yml~']) {
    assert.equal(classifyPath(p).action, 'skip', p);
  }
  for (const p of ['src/secretary.js', 'notes.bak', 'src/token-utils.js']) assert.equal(classifyPath(p).action, 'read', p);
});

test('round 2: ordinary code and config keep their shape', () => {
  const code = 'if (password == other) {}\nconst a = { key: "name", label: "x" };\nfunction check(password: string) {}\nconst total = price * qty;\n';
  const r = redact(code, { ext: '.ts' });
  assert.equal(r.redactions, 0, r.text);
});
