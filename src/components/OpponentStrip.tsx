import React from 'react';
import { Card, GamePhase, PlayerConfig } from '../game/types';
import { CardBack } from './PlayingCard';

interface OpponentStripProps {
  opponents: PlayerConfig[];
  phase: Exclude<GamePhase, 'TITLE_MENU'>;
  activePlayer: number;
  hands: Card[][];
  hasOpened: boolean[];
  openedWith: (number | null)[];
  speech: Record<number, string>;
  isSimple?: boolean;
}

export function OpponentStrip({
  opponents,
  phase,
  activePlayer,
  hands,
  hasOpened,
  openedWith,
  speech,
  isSimple = false,
}: OpponentStripProps) {
  return (
    <section
      aria-label="Adversaires"
      className="relative z-10 mx-auto flex w-full max-w-6xl flex-nowrap items-stretch justify-center gap-1.5 px-2 pt-1.5 sm:flex-wrap sm:items-start sm:gap-6 sm:px-6 sm:pt-4"
    >
      {opponents.map((opp) => {
        const isActive = phase === 'PLAYING' && activePlayer === opp.index;
        const oppCards = hands[opp.index];
        const oppOpened = hasOpened[opp.index];
        const oppOpenPts = openedWith[opp.index];
        const note = speech[opp.index];

        return (
          <div
            key={opp.index}
            className={`flex min-w-0 flex-1 max-w-[280px] flex-col rounded-lg border px-2 py-1 backdrop-blur-xs transition-colors sm:min-w-[140px] sm:rounded-xl sm:px-3.5 sm:py-2.5 ${
              isActive
                ? 'border-[#E5C158]/60 bg-[#0A2218]/90'
                : 'border-white/10 bg-[#071610]/75'
            }`}
          >
            <div className="flex items-center justify-between gap-1 text-[11px] sm:gap-2 sm:text-xs">
              <div className="flex items-center gap-1 min-w-0 sm:gap-1.5">
                <span
                  className={`truncate font-semibold ${
                    isActive ? 'text-[#E5C158]' : 'text-[#F5F2EB]'
                  }`}
                >
                  {opp.name}
                </span>
                {isActive && (
                  <span className="hidden text-[11px] font-medium text-[#E5C158] whitespace-nowrap sm:inline">
                    · Son tour
                  </span>
                )}
              </div>
              <span className="font-mono text-[10px] tabular-nums text-[#C8D4CE] whitespace-nowrap sm:text-[11px]">
                {oppCards.length}
                <span className="hidden sm:inline">
                  {' '}
                  {oppCards.length > 1 ? 'cartes' : 'carte'}
                </span>
                <span className="sm:hidden">c</span>
              </span>
            </div>

            <div className="mt-0.5 flex items-center justify-between gap-1 sm:mt-1.5 sm:gap-2">
              <div className="min-w-0 text-[10px] leading-tight text-[#9FB3AA] sm:text-[11px]">
                {isSimple ? (
                  <span className="truncate block">
                    {note || 'En main'}
                  </span>
                ) : oppOpened ? (
                  <span className="truncate block text-[#D4AF37]">
                    <span className="hidden sm:inline">Ouvert ({oppOpenPts} pts)</span>
                    <span className="sm:hidden">{oppOpenPts} pts</span>
                  </span>
                ) : (
                  <span className="truncate block">
                    <span className="hidden sm:inline">Non ouvert</span>
                    <span className="sm:hidden">{note || 'Fermé'}</span>
                  </span>
                )}
                {note && (
                  <span className="hidden truncate text-[#D4DDD9] sm:block">{note}</span>
                )}
              </div>

              <div
                className="hidden items-center -space-x-7 sm:flex"
                aria-hidden="true"
              >
                {Array.from({ length: Math.min(oppCards.length, 6) }).map(
                  (_, i) => (
                    <CardBack
                      key={i}
                      size="xs"
                      className="scale-75 origin-right"
                    />
                  )
                )}
              </div>
            </div>
          </div>
        );
      })}
    </section>
  );
}
