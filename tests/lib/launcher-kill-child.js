/* Child process for the LAUNCH-1a kill tests: runs an import (or a pointer write) with a file system that SIGKILLs this very process at the Nth
   mutating call, so the state left behind is exactly what an abrupt power loss or a pulled card would leave. Test support only. */
'use strict';
const W = require('./launcher-world.js'), B = require('../../tools/launcher/lib/builds.js');
const a = JSON.parse(process.argv[3]); const fs = W.fs;
const cfg = JSON.parse(fs.readFileSync(W.path.join(a.home, 'config.json'), 'utf8'));
const wf = W.wrapFs(fs, { failAt: a.killAt, onFail: () => process.kill(process.pid, 'SIGKILL') });
B.importBuild({ fs: wf, cfg, srcDir: a.src });
