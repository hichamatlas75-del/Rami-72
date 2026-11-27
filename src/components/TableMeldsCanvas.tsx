import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { PlayerConfig, TableMeld } from '../game/types';
import { PlayingCard } from './PlayingCard';

interface TableMeldsCanvasProps {
  isSimple?: boolean;
  tableMelds: TableMeld[];
  players: PlayerConfig[];
  humanOpened: boolean;
  extendableMeldIds: Set<string>;
  swappableMeldIds: Set<string>;
  revealMeldIds?: Set<string>;
  onClickTableMeld: (meld: TableMeld) => void;
}

export function TableMeldsCanvas({
  isSimple = false,
  tableMelds,
  players,
  humanOpened,
  extendableMeldIds,
  swappableMeldIds,
  revealMeldIds,
  onClickTableMeld,
}: TableMeldsCanvasProps) {
  return (
    <section
      aria-label="Combinaisons étalées sur le tapis"
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[#D4AF37]/18 bg-[#061810]/38 p-2 backdrop-blur-[1px] sm:rounded-2xl sm:p-4"
    >
      <div className="mb-1.5 flex shrink-0 flex-wrap items-center justify-between gap-1 text-[11px] text-[#B8C7C0] sm:mb-2.5 sm:gap-2 sm:text-xs">
        <span className="font-medium text-[#E4ECE8]">
          Tapis des combinaisons ({tableMelds.length})
        </span>
        {!isSimple && humanOpened && extendableMeldIds.size > 0 && (
          <span className="font-medium text-[#E5C158]">
            Touchez une combinaison dorée pour compléter
          </span>
        )}
        {!isSimple &&
          humanOpened &&
          extendableMeldIds.size === 0 &&
          swappableMeldIds.size > 0 && (
            <span className="font-medium text-[#E5C158]">
              Touchez la combinaison pour récupérer le Joker
            </span>
          )}
      </div>

      {tableMelds.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center rounded-lg border border-dashed border-white/12 px-3 py-2 text-center sm:rounded-xl sm:px-6 sm:py-6">
          <p className="font-display text-sm text-[#E4ECE8] sm:text-lg">
            {isSimple
              ? 'Gardez vos combinaisons en main jusqu’à la victoire'
              : 'Le tapis attend la première ouverture à 72 points'}
          </p>
          <p className="mt-0.5 hidden max-w-md text-xs leading-relaxed text-[#9BB0A7] sm:mt-1 sm:block">
            {isSimple
              ? 'Formez vos suites (même couleur) et vos trios ou carrés (couleurs différentes) avec vos 13 cartes : le premier qui combine toute sa main étale sur le tapis et gagne.'
              : 'Préparez vos suites (même couleur) et vos trios ou carrés (couleurs différentes) jusqu’à atteindre au moins 72 points pour étaler.'}
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-wrap content-start gap-1.5 overflow-y-auto pr-0.5 sm:gap-3 sm:pr-1">
          <AnimatePresence>
            {tableMelds.map((meld) => {
              const canExtend = extendableMeldIds.has(meld.id);
              const canSwap = swappableMeldIds.has(meld.id);
              const isTarget = canExtend || canSwap;
              const isRevealedWin = revealMeldIds?.has(meld.id) ?? false;
              const ownerName = players[meld.ownerIndex]?.name ?? '';
              const meldLabel =
                meld.type === 'run'
                  ? 'Suite'
                  : meld.slots.length >= 4
                  ? 'Carré'
                  : 'Trio';

              return (
                <motion.div
                  key={meld.id}
                  initial={{ opacity: 0, scale: 0.94, y: 6 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                  className="max-w-full"
                >
                  <button
                    type="button"
                    onClick={() => isTarget && onClickTableMeld(meld)}
                    disabled={!isTarget}
                    className={`group flex max-w-full flex-col items-start rounded-lg border p-1.5 text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5C158] sm:rounded-xl sm:p-2 ${
                      isTarget
                        ? 'cursor-pointer border-[#E5C158] bg-[#163C2B]/90 shadow-[0_0_20px_rgba(212,175,55,0.28)] hover:bg-[#1C4A35]'
                        : isRevealedWin
                        ? 'cursor-default border-[#E5C158]/80 bg-[#143728]/90 shadow-[0_0_22px_rgba(212,175,55,0.26)]'
                        : 'cursor-default border-white/10 bg-[#081A13]/75'
                    }`}
                  >
                    <div className="mb-1 flex w-full items-center justify-between gap-1.5 text-[10px] sm:mb-1.5 sm:gap-2 sm:text-[11px]">
                      <span className="text-[#B8C7C0]">
                        {ownerName} ·{' '}
                        {isSimple ? (
                          <span className="text-[#E5C158]">{meldLabel}</span>
                        ) : (
                          <span className="font-mono tabular-nums text-[#E5C158]">
                            {meld.points} pts
                          </span>
                        )}
                      </span>
                      {canSwap ? (
                        <span className="font-semibold text-[#E5C158]">
                          Échanger Joker
                        </span>
                      ) : canExtend ? (
                        <span className="font-semibold text-[#E5C158]">
                          + Compléter
                        </span>
                      ) : isRevealedWin ? (
                        <span className="font-semibold text-[#E5C158]">
                          Étalé
                        </span>
                      ) : null}
                    </div>

                    <div className="flex max-w-full items-center -space-x-2.5 overflow-x-auto pb-0.5">
                      {meld.slots.map((slot) => (
                        <PlayingCard
                          key={slot.card.id}
                          card={slot.card}
                          size="table"
                          className="shrink-0"
                          represents={
                            slot.card.isJoker
                              ? {
                                  rank: slot.effectiveRank,
                                  suit: slot.effectiveSuit,
                                }
                              : undefined
                          }
                        />
                      ))}
                    </div>
                  </button>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}
    </section>
  );
}
