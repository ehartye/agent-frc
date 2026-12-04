import {createRehearsalMotion} from './rehearsal-motion.mjs';
import {createFieldPieceMotion} from './field-piece-motion.mjs';
import { createRehearsalGame } from './rehearsal-game.mjs';
import { createTerminalRehearsal } from './rehearsal-terminal.mjs';
import { fieldGeometry } from './field-rehearsal-geometry.mjs';

// These factories are serialized by the existing practice builder.
export function createFieldRehearsal(profile) {
  const geom=fieldGeometry(profile), model=profile.rehearsal;
  const supported=Boolean(model?.schema==='field-rehearsal/v1');
  const game=supported ? createRehearsalGame(profile,geom,createFieldPieceMotion(profile,geom)) : null;
  const terminal=supported ? createTerminalRehearsal(profile) : null;
  return createRehearsalMotion({geom,model,game,terminal,supported,
    field:profile.field,frameProfile:profile.frameProfile});
}
