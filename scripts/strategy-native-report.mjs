import {readFileSync} from 'node:fs';
import {inlineThemeFonts} from './theme-fonts.mjs';

const escape=value=>String(value).replace(/[&<>"']/g,c=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[c]));
const num=value=>Number(value.toFixed(3));

/** Project-local report. The comparison JSON remains the authority for the selected trial. */
export function nativeStrategyPage(comparison,pin) {
  const {status,reason,contexts,cells,study,plannedMatches,provenance,selection,modeledReading}=comparison;
  const data={
    comparison:pin,
    roles:[...new Set(cells.map(({role})=>role))],
    contexts:contexts.map(({id,field})=>({id,
      phases:field.phases.map(({name,start,end})=>({name,start,end})),
      stations:field.stations
    })),
    cells:cells.map(({role,context,focal,trials})=>({role,context,
      robot:focal.side[0].toUpperCase()+focal.slot,
      trials:trials.map(({sample,score,status,scoringOpen,match})=>({sample,score,status,
        scoringOpen:scoringOpen.map(({test,holder})=>({test,holder})),
        placements:match.motion.events.filter(row=>row.operation==='place' && row.robot===focal.side[0].toUpperCase()+focal.slot)
          .map(({key,t,piece,support})=>({key,t,piece,support}))
      }))
    }))
  };
  const ranking=status==='complete'?
    '<dl class="ranking"><div><dt>Best worst-case margin</dt><dd>'+escape(comparison.maximin.join(', '))+
    '</dd></div><div><dt>Lowest maximum regret</dt><dd>'+escape(comparison.minimaxRegret.join(', '))+'</dd></div></dl>':
    '<p class="notice"><strong>Ranking open.</strong> '+escape(reason)+'</p>';
  const rows=cells.map(({role,context,score,margin})=>'<tr><th scope="row">'+escape(role)+
    '</th><td>'+escape(context)+'</td>'+(score?'<td>'+num(score.blue)+'–'+num(score.red)+'</td><td>'+num(margin)+'</td>':
      '<td>Open</td><td>—</td>')+'</tr>').join('\n');
  const replacements={
    fonts:inlineThemeFonts(),
    basis:[study,plannedMatches+' sampled matches',selection.level,modeledReading??'Default reading']
      .map(escape).join(' · ')+'<br>Kernel revision <code>'+escape(provenance.revision)+'</code>',
    ranking,rows,
    // Keep project labels inert even when they contain HTML end tags.
    report:JSON.stringify(data).replaceAll('<','\\u003c')
  };
  const template=readFileSync(new URL('../templates/strategy-native.html',import.meta.url),'utf8');
  return template.replace(/<!-- (fonts|basis|ranking|rows|report) -->/g,(_,key)=>replacements[key]);
}
