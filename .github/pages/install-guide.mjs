// Writes the source of install-guide.pdf as one self-contained HTML page. README.md in this folder says how to print it.
// Usage: node .github/pages/install-guide.mjs OUTPUT.html
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const output = process.argv[2];
if (!output) throw Error('Usage: node .github/pages/install-guide.mjs OUTPUT.html');
const fontFolder = path.join(root, 'templates/preliminary-review-fonts');
const fonts = readFileSync(path.join(fontFolder, 'fonts.css'), 'utf8').replace(/url\("([^"]+)"\)/g, (_, file) =>
  `url(data:font/woff2;base64,${readFileSync(path.join(fontFolder, file)).toString('base64')})`);
const logo = name => `data:image/svg+xml;base64,${readFileSync(path.join(root, 'docs/brand', name)).toString('base64')}`;
const cmd=(label,s)=>`<div class="cmd"><div class="lab">${label}</div><pre>${s.replace(/&/g,'&amp;').replace(/</g,'&lt;')}</pre></div>`;
const ask=s=>`<div class="ask"><span>Ask your agent</span><p>${s}</p></div>`;
const L=(u,t)=>`<a href="${u}">${t}</a>`;
const GH='https://github.com/ehartye/',GP='https://ehartye.github.io/';
const step=(n,t,b)=>`<section class="step"><div class="n">${n}</div><div class="b"><h2>${t}</h2>${b}</div></section>`;
const page=(i,b)=>`<div class="page">${i>1?`<header><img src="${logo('agent-frc-mark-on-dark.svg')}"><b>Agent FRC</b><span>Install guide</span></header>`:''}<main>${b}</main><footer><span>Agent FRC install guide</span><span>${i} of 4</span></footer></div>`;
const html=`<!doctype html><html lang="en"><meta charset="utf-8"><title>Install guide: Agent FRC and the FRC bot compendium</title><style>${fonts}
@page{size:8.5in 11in;margin:0}*{box-sizing:border-box;margin:0}
body{font:400 11.5pt/1.45 "Source Sans 3";color:#1d2b45;-webkit-print-color-adjust:exact}
.page{width:8.5in;height:11in;position:relative;overflow:hidden;break-after:page}.page:last-child{break-after:auto}
main{padding:.42in .7in 0}header{background:#142f63;color:#fff;height:.55in;padding:0 .7in;display:flex;align-items:center;gap:9px;border-bottom:3px solid #ff8c42;font-size:12pt}header img{height:27px}header span{margin-left:auto;font-size:10pt;color:#cfdcf5}
footer{position:absolute;bottom:.35in;left:.7in;right:.7in;display:flex;justify-content:space-between;font-size:9pt;color:#5a6a86}
h1,h2,h3{font-family:"Barlow Condensed";font-weight:700;color:#12295a;line-height:1.08}h1{font-size:44pt;color:#fff}h2{font-size:23pt;margin-bottom:6px}h3{font-size:15pt;font-weight:600;margin:0 0 3px}
p+p,.step p{margin-top:6px}a{color:#1d4fb0;text-decoration:none;font-weight:600}
.hero{background:#142f63;color:#fff;padding:.6in .7in .5in;border-bottom:5px solid #ff8c42}.hero img{height:62px;display:block;margin-bottom:.32in}.hero p{font-size:14pt;color:#dbe5f8;margin-top:10px;max-width:6.4in}
.two{display:grid;grid-template-columns:1fr 1.05in 1fr;align-items:stretch;margin-bottom:.32in}.box{border:2px solid #142f63;border-radius:10px;padding:13px 15px}.box.c{border-color:#e4692b}.join{display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:9.5pt;color:#5a6a86;text-align:center;line-height:1.2}.join svg{width:78px}
table{width:100%;border-collapse:collapse;font-size:11pt}th{text-align:left;font-size:10pt;color:#5a6a86;font-weight:600;padding:3px 8px 3px 0}td{border-top:1px solid #d5ddeb;padding:6px 8px 6px 0;vertical-align:top}
code,pre{font-family:"IBM Plex Mono",Consolas,monospace}code{font-size:.88em;background:#eaf0fa;padding:1px 4px;border-radius:3px;white-space:nowrap}
.step{display:flex;gap:16px;margin-bottom:.27in}.n{flex:none;width:42px;height:42px;border-radius:50%;background:#142f63;color:#fff;font:700 22pt/42px "Barlow Condensed";text-align:center}.b{flex:1;min-width:0;padding-top:4px}
.cmd{margin-top:9px;border-radius:7px;overflow:hidden;border:1px solid #142f63}.lab{background:#142f63;color:#fff;font-size:9.5pt;font-weight:600;padding:3px 12px}pre{background:#f3f6fc;padding:8px 12px;font-size:9.8pt;line-height:1.55;white-space:pre}
.ask{margin-top:9px;background:#fff1e7;border:1px solid #ff8c42;border-radius:7px;padding:8px 13px}.ask span{font-size:9.5pt;font-weight:700;color:#9c4210}.ask p{margin:1px 0 0!important;font-size:12pt}
.ok{margin-top:9px!important;font-size:11pt}.ok b{color:#12295a}
.try{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px;margin-bottom:.28in}.try .ask{margin:0}
.links{columns:2;list-style:none;padding:0}.links li{margin-bottom:4px}
.page:nth-of-type(2) main{padding-top:.28in}.page:nth-of-type(2) .step{margin-bottom:.16in}.page:nth-of-type(2) .cmd{margin-top:7px}main:empty{padding:0}</style><body>`+
page(1,`</main><div class="hero"><img src="${logo('agent-frc-logo-on-dark.svg')}" alt="Agent FRC"><h1>Install guide</h1><p>Set up Agent FRC and the FRC bot compendium together, so your coding agent can help your team design and look up how past robots did it.</p></div><main>
<div class="two"><div class="box"><h3>Agent FRC</h3>A plugin for your coding agent. It walks students from Kickoff through robot design and code.</div><div class="join"><svg viewBox="0 0 78 20"><path d="M2 10H68M60 3l9 7-9 7" fill="none" stroke="#e4692b" stroke-width="3"/></svg>searches</div><div class="box c"><h3>FRC bot compendium</h3>A searchable record of hundreds of past robots, with links to the evidence.</div></div>
<h2>Before you start</h2><p style="margin-bottom:6px">Install these first. Run each check in a terminal: PowerShell on Windows, Terminal on Mac.</p>
<table><tr><th style="width:1.85in">You need</th><th style="width:1.75in">Check</th><th>Notes</th></tr>
<tr><td><b>A coding agent</b></td><td>It opens and you’re signed in</td><td>Claude Code, Codex or Antigravity. One is enough.</td></tr>
<tr><td><b>${L('https://git-scm.com/downloads','Git')}</b></td><td><code>git --version</code></td><td>Any current version.</td></tr>
<tr><td><b>${L('https://nodejs.org/','Node.js')} 22 or newer</b></td><td><code>node --version</code></td><td>Runs the plugin’s tools.</td></tr>
<tr><td><b>${L('https://www.python.org/downloads/','Python')} 3.14 or newer</b></td><td><code>python --version</code></td><td>The command must be <code>python</code>. If only <code>python3</code> works, ask your agent to make <code>python</code> run it.</td></tr></table>
<p style="margin-top:10px">Autodesk Fusion and WPILib can wait. You need Fusion for detailed CAD and WPILib for robot code.</p>`)+
page(2,step(1,'Install Agent FRC',`<p>Run the commands for the coding agent you use.</p>${cmd('Claude Code','claude plugin marketplace add ehartye/agent-frc\nclaude plugin install agent-frc@agent-frc-marketplace')}${cmd('Codex','codex plugin marketplace add ehartye/agent-frc\ncodex plugin add agent-frc@agent-frc-marketplace')}${cmd('Antigravity','git clone https://github.com/ehartye/agent-frc.git\nagy plugin install ./agent-frc')}<p class="ok">Then <b>start a new session</b>. A session that was already open won’t have the plugin.</p>`)+
step(2,'Prepare the game tools',`<p>These hold the game rules, field and match simulator. In the new session, put your season’s year in place of [year]:</p>${ask('Set up Agent FRC and prepare the game tools for the [year] season.')}<p class="ok">Your agent downloads the tools and checks them. Allow a few minutes and about 750 MB of space.</p><p class="ok"><b>You’re ready when</b> your agent reports that the game tools are ready and lists your season.</p>`)+
step(3,'Get the compendium',`<p>To browse robots, there is nothing to install: open the ${L(GP+'frc-bot-compendium/','compendium website')}.</p><p>For Agent FRC to search it, you need a copy on your computer. Put it somewhere permanent, <b>outside your robot project</b>.</p>${cmd('Windows or Mac','git clone https://github.com/ehartye/frc-bot-compendium.git\ncd frc-bot-compendium\npython tools/discovery.py build')}<p class="ok"><b>You’re ready when</b> it prints <code>Indexed</code> and the number of examples it found.</p>`))+
page(3,step(4,'Connect the two',`<p>Stay in the <code>frc-bot-compendium</code> folder. This tells Agent FRC where to find it, and gives it permission to run the compendium’s search.</p>${cmd('Windows (PowerShell)','setx FRC_EXAMPLE_PROVIDER "$PWD\\tools\\discovery.py"')}${cmd('Mac (Terminal)','echo "export FRC_EXAMPLE_PROVIDER=\'$PWD/tools/discovery.py\'" >> ~/.zshrc')}<p class="ok">Close your terminal and coding agent completely, then open them again. On a Mac, start your coding agent from the terminal so it picks up the setting.</p>`)+
step(5,'Check that they work together',`${ask('Using Agent FRC, find past examples of robots that pick up foam balls from the floor.')}<p class="ok"><b>You’re done when</b> the answer names specific teams and years and links to sources. If it says no example provider is set, repeat step 4.</p>`)+`<h2>First things to try</h2><div class="try">${ask('Start conceptual design for our team. Walk us through each decision.')}${ask('Let’s practice with a past game.')}${ask('How did past teams stop intake jams?')}${ask('Give our students a first robot coding lesson.')}</div>`)+
page(4,`<h2>Keep them up to date</h2>${cmd('Claude Code','claude plugin marketplace update agent-frc-marketplace\nclaude plugin update agent-frc@agent-frc-marketplace')}${cmd('Codex','codex plugin marketplace upgrade agent-frc-marketplace\ncodex plugin add agent-frc@agent-frc-marketplace')}${cmd('Antigravity, from the folder that holds agent-frc','git -C ./agent-frc pull\nagy plugin install ./agent-frc')}${cmd('Compendium, from the frc-bot-compendium folder','git pull\npython tools/discovery.py build')}<p class="ok" style="margin-bottom:.24in">Start a new session after updating the plugin, then ask your agent to check the game tools again.</p>
<h2>If something goes wrong</h2><table><tr><td style="width:2.5in"><b>Agent FRC doesn’t show up</b></td><td>Start a new session. In a desktop app, quit and reopen it.</td></tr><tr><td><b>Python is too old or not found</b></td><td>Install 3.14 or newer, open a new terminal and check <code>python --version</code> again.</td></tr><tr><td><b>No past examples come back</b></td><td>Repeat step 4. If you moved the compendium folder, run it from the new place.</td></tr><tr><td><b>Anything else</b></td><td>Ask your agent: “Run the Agent FRC setup check.”</td></tr></table>
<h2 style="margin-top:.24in">Links</h2><table>${[['Agent FRC workflow guide',GP+'agent-frc/'],['Agent FRC on GitHub',GH+'agent-frc'],['Compendium website',GP+'frc-bot-compendium/'],['Compendium on GitHub',GH+'frc-bot-compendium']].map(([t,u])=>`<tr><td style="width:2.5in"><b>${t}</b></td><td>${L(u,u.slice(8))}</td></tr>`).join('')}</table>`)+`</body></html>`;
writeFileSync(output, html);
