'use strict';
// 统一隔离使用 os.tmpdir() 的测试。桌面交互另用 check-desktop.ps1。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const args=process.argv.slice(2);
if(args.length>1 || args.length && args[0]!=='--quick') throw Error('用法：node tools/check-tests.cjs [--quick]');
const root=fs.realpathSync(os.tmpdir());
const dir=fs.mkdtempSync(path.join(root,'ai-child-tests-'));
const files=args.length?['tests/chat-tone.test.cjs','tests/garden.test.cjs','tests/review-065.test.cjs','tests/review-163.test.cjs','tests/review-228.test.cjs','tests/chat-delivery.test.cjs','tests/chat-cost.test.cjs','tests/provider-routing.test.cjs','tests/abilities.test.cjs','tests/review-215.test.cjs','tests/review-214.test.cjs','tests/review-213.test.cjs','tests/review-212.test.cjs','tests/atelier.test.cjs','tests/atelier-audit.test.cjs','tests/reliability.test.cjs','tests/cross-feature.test.cjs','tests/decisions.test.cjs','tests/companion.test.cjs','tests/inner-life.test.cjs','tests/agency.test.cjs','tests/story.test.cjs']:['tests/*.test.cjs'];
try {
  const result=spawnSync(process.execPath,['--test','--test-concurrency=1','--test-reporter=spec',...files],{
    cwd:path.resolve(__dirname,'..'),stdio:'inherit',env:{...process.env,TEMP:dir,TMP:dir,TMPDIR:dir}
  });
  if(result.error) throw result.error;
  process.exitCode=result.status ?? 1;
} finally {
  // 创建后再核验一次，避免清理被替换的目录。不要跟随测试创建的链接。
  if(path.dirname(dir)!==root || !path.basename(dir).startsWith('ai-child-tests-') ||
     fs.lstatSync(dir).isSymbolicLink() || fs.realpathSync(dir)!==dir ||
     fs.readdirSync(dir,{recursive:true,withFileTypes:true}).some(e=>e.isSymbolicLink()))
    throw Error('测试目录已变化，保留现场 '+dir);
  fs.rmSync(dir,{recursive:true,maxRetries:3});
}
