// Round-3 regressions: the reviewer's variant probe (p2r2-probe-variants), end to end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../../packages/project-intelligence/redact.js';
import { buildIndex } from '../../packages/project-intelligence/index-builder.js';

const VARIANTS = [
 ['yaml_next_line_list','.yaml','passwords:\n  - hunter2hunter2\n  - Zq8vLm2Xr9TpQw41','hunter2hunter2'],
 ['yaml_blank_between','.yaml','token:\n\n  Zq8vLm2Xr9TpQw41','Zq8vLm2Xr9TpQw41'],
 ['yaml_folded','.yaml','secret: >-\n  Zq8vLm2Xr9\n  TpQw41abcd','TpQw41abcd'],
 ['toml','.toml','api_key = \'Zq8vLm2Xr9TpQw41\'','Zq8vLm2Xr9TpQw41'],
 ['ini_spaces','.ini','password   =   Zq8vLm2Xr9TpQw41','Zq8vLm2Xr9TpQw41'],
 ['js_concat3','.js','const apiKey = "Zq8v" +\n "Lm2X" +\n "r9Tp";','Lm2X'],
 ['js_template_multi','.js','const secret = `\nZq8vLm2Xr9TpQw41\n`;','Zq8vLm2Xr9TpQw41'],
 ['ar_key_yaml','.yaml','كلمة_المرور:\n  hunter2hunter2','hunter2hunter2'],
 ['ar_key_colon','.json','{"رمز": "x", "كلمة المرور": "Zq8vLm2Xr9TpQw41"}','Zq8vLm2Xr9TpQw41'],
 ['curl_u_quoted','.sh','curl --user "admin:Sup3rS3cretValue" https://x','Sup3rS3cretValue'],
 ['curl_user_eq','.sh','curl --user=admin:Sup3rS3cretValue https://x','Sup3rS3cretValue'],
 ['wget_pw','.sh','wget --password=Sup3rS3cretValue https://x','Sup3rS3cretValue'],
 ['mysql_p','.sh','mysql -u root -pSup3rS3cretValue db','Sup3rS3cretValue'],
 ['escaped_dq','.js','const password = "a\\"b-S3cr3tPassw0rd";','S3cr3tPassw0rd'],
 ['b64_pad','.txt','Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4YWJjZGVm==','Zm9vYmFyYmF6'],
 ['b64_in_json','.json','{"data":"aGVsbG8gd29ybGQgdGhpcyBpcyBhIGxvbmcgYmFzZTY0IGJsb2I="}','aGVsbG8gd29ybGQ'],
 ['two_keys_one_line','.js','a={password:"hunter2hunter2",token:"Zq8vLm2Xr9TpQw41"}','Zq8vLm2Xr9TpQw41'],
 ['xml','.xml','<password>hunter2hunter2</password>','hunter2hunter2'],
 ['xml_attr','.xml','<add key="secret" value="Zq8vLm2Xr9TpQw41"/>','Zq8vLm2Xr9TpQw41'],
 ['bash_array','.sh','TOKENS=(Zq8vLm2Xr9TpQw41 other)','Zq8vLm2Xr9TpQw41'],
];
test('round 3: variant shapes (template literals, curl --user=, mysql -pSECRET, XML elements, lists, folded scalars...) never leak', () => {
  for (const [name, ext, text, secret] of VARIANTS) {
    const r = redact(text, { ext });
    assert.ok(!r.text.includes(secret), `${name}: redact() leaked`);
    assert.equal(r.text.split('\n').length, text.split('\n').length, `${name}: line count changed`);
    const ix = buildIndex([{ path: `f${ext}`, text, ext, hash: 'h' }]);
    const word = (secret.match(/[A-Za-z0-9]{6,}/) || [secret])[0];
    assert.ok(!JSON.stringify(ix.search(word).hits).includes(secret), `${name}: search leaked`);
  }
});

test('round 3: documented over-redaction (harmless fields, regex literals) and line preservation', () => {
  const code = "const colors = { token: 'brand' };\n  passwordRegex = /^(?=.*\\d)[A-Za-z\\d]{8,}$/;\nfunction ok() { return 1; }\n";
  const r = redact(code, { ext: '.js' });
  assert.equal(r.redactions, 2, 'both harmless lines are over-redacted (documented false positives)');
  assert.equal(r.text.split('\n').length, code.split('\n').length);
  assert.ok(r.text.includes('function ok() { return 1; }'));
});
