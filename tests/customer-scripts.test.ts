import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const shell = spawnSync('sh', ['-c', 'exit 0']).status === 0;
const skip = shell ? false : 'Requires POSIX sh';
const script = 'deploy/customer/imt-customer';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-plans-'));
  const setup = (slug:string, state:string, port:number)=>{
    const dir=path.join(root,'customers',slug);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'instance.json'), JSON.stringify({
      slug, domain:'app.'+slug+'.example', image_tag:'registry/imt:app-0123456789ab', state, port,
    }));
  };
  setup('alpha','active',8200);
  setup('bravo','suspended',8201);
  setup('delta','deleted',8203);
  const dry = (args:string[],ports='') => spawnSync('sh',[script,...args,'--dry-run'],{
    encoding:'utf8',
    env:{ ...process.env, IMT_DRY_ROOT:root.replaceAll('\\','/'), IMT_DRY_PORTS:ports },
  });
  return { root, dry };
}

test('dry run reserves suspended ports and masks secrets without writing state',{skip},()=>{
  const {root,dry}=fixture();
  const args=['create','charlie','--domain','app.charlie.example','--image','app-0123456789ab'];
  const result=dry(args);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/APP_PORT=8202/);
  assert.match(result.stdout,/docker compose -p imt-charlie/);
  assert.match(result.stdout,/INNOVISTA_ENCRYPTION_KEY=<masked-64-hex>/);
  assert.match(result.stdout,/INNOVISTA_SETUP_TOKEN=<masked-48-hex>/);
  assert.doesNotMatch(result.stdout, /@[A-Z_]+@|[a-f0-9]{48,}/);
  assert.equal(fs.existsSync(path.join(root,'customers','charlie')),false);
  assert.equal(fs.existsSync(path.join(root,'audit.log')),false);
  for (const input of ['Acme!', 'bad/name','valid\nbad','-invalid','alpha'])
    assert.notEqual(dry(['create',input,...args.slice(2)]).status,0);
  assert.notEqual(dry([...args,'--domain','imt.innovista.com']).status,0);
  assert.notEqual(dry(args,Array.from({length:100},(_,i)=>String(i+8200)).join(' ')).status,0);
});

test('operator actions check state and written authorization before preview',{skip},()=>{
  const {dry}=fixture();
  const list=dry(['list']);
  assert.equal(list.status,0,list.stderr);
  assert.match(list.stdout,/alpha .* active/);
  assert.match(list.stdout,/bravo .* suspended/);
  assert.equal(dry(['resume','alpha']).status,2);
  assert.equal(dry(['export','delta','--request','ticket','--reason','client']).status,2);
  assert.notEqual(dry(['export','alpha','--request','ticket']).status,0);
  assert.notEqual(dry(['export','alpha','--reason','client']).status,0);
  assert.notEqual(dry(['suspend','alpha']).status,0);
  assert.match(dry(['suspend','alpha','--reason','ticket']).stdout,/stop .*swap vhost.*reload[\s\S]*audit/);
  assert.match(dry(['upgrade','alpha','app-abcdef1']).stdout,/backup\.ts.*up -d.*rollback/);
  assert.match(dry(['resume','bravo']).stdout,/docker start.*restore vhost/);
  const remove=['delete','bravo','--request','ticket','--confirm','bravo'];
  assert.equal(dry(['delete','alpha',...remove.slice(2)]).status,2);
  assert.notEqual(dry(remove.slice(0,-2)).status,0);
  assert.notEqual(dry([...remove,'--confirm','alpha']).status,0);
  assert.notEqual(dry([...remove,'--retain-days','0']).status,0);
  assert.match(dry(remove).stdout,/export.*encrypt.*container.*volume.*vhost.*env.*backups.*verify removal/);
});

test('compose has private resources and a narrow provider environment',()=>{
  const yml=fs.readFileSync('deploy/customer/docker-compose.customer.yml','utf8');
  assert.doesNotMatch(yml,/innovista-research-ai|OPENAI_API_KEY|OPENROUTER_API_KEY/);
  assert.match(yml,/127\.0\.0\.1:/);
  assert.match(yml,/INSTANCE\}_data/);
  assert.match(yml,/INSTANCE\}_net/);
});
