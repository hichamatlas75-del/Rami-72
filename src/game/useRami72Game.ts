import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  MAX_OPENING_CARDS,
  OpeningValidationResult,
  canPlayerDrawDiscard,
  chooseAIDiscard,
  chooseSimpleAIDiscard,
  computeHandPenalty,
  createDoubleDeck,
  decideAIDrawSource,
  decideSimpleAIDrawSource,
  findBestCoverageMelds,
  findBestDisjointMelds,
  findBestOpeningMelds,
  findSimpleWinSolution,
  planLayoffs,
  sortHand,
  tryExtendTableMeld,
  trySwapJokerInMeld,
  validateMeld,
  validateOpeningMelds,
} from './rami72Engine';
import { ramiAudio } from './sound';
import {
  Card,
  Difficulty,
  GameMode,
  GamePhase,
  PlayerConfig,
  PlayerCount,
  PlayerRoundScore,
  RoundResult,
  SUIT_META,
  SortMode,
  TableMeld,
  TotalRounds,
  TurnStep,
  buildPlayersForCount,
} from './types';

export const INITIAL_THRESHOLD = 72;

type SoundCueKind =
  | 'snap'
  | 'deal'
  | 'meld'
  | 'open72'
  | 'round_win'
  | 'round_lose';

interface SoundCue {
  seq: number;
  kind: SoundCueKind;
}

export interface TableState {
  phase: Exclude<GamePhase, 'TITLE_MENU'>;
  roundNumber: number;
  players: PlayerConfig[];
  hands: Card[][];
  stock: Card[];
  discard: Card[];
  tableMelds: TableMeld[];
  hasOpened: boolean[];
  openedWith: (number | null)[];
  /** Highest opening total laid down so far in this round; next opener must beat it (> highestOpeningScore) */
  highestOpeningScore: number | null;
  lastOpenerIndex: number | null;
  activePlayer: number;
  turnStep: TurnStep;
  /** True right after the deal while the initial 15th card sits untouched on the tapis */
  isInitialTapisCard: boolean;
  /** Prevents immediately discarding the exact card just picked from the discard pile */
  drawnFromDiscardId: string | null;
  /** When an unopened Rami 72 player draws topDiscard after the 15th card, they must open immediately using it in a 2nd trio/suite */
  mustOpenWithDiscardId: string | null;
  /** Tracks the exact card drawn by the human on their current turn */
  lastDrawnCardId: string | null;
  speech: Record<number, string>;
  cumulativePenalty: number[];
  roundsWon: number[];
  roundResult: RoundResult | null;
  revealWinnerIndex: number | null;
  revealMeldIds: string[];
  soundCue: SoundCue | null;
}

function nextSoundCue(prev: TableState | null, kind: SoundCueKind): SoundCue {
  return {
    seq: (prev?.soundCue?.seq ?? 0) + 1,
    kind,
  };
}

export function getRequiredThreshold(highestOpeningScore: number | null): number {
  return highestOpeningScore === null
    ? INITIAL_THRESHOLD
    : highestOpeningScore + 1;
}

export function formatCardShort(card: Card): string {
  if (card.isJoker) return 'Joker';
  return `${card.rank}${SUIT_META[card.suit!].symbol}`;
}

function dealNewRound(params: {
  mode: GameMode;
  roundNumber: number;
  players: PlayerConfig[];
  cumulativePenalty: number[];
  roundsWon: number[];
  sortMode: SortMode;
  soundCue?: SoundCue | null;
}): TableState {
  const {
    mode,
    roundNumber,
    players,
    cumulativePenalty,
    roundsWon,
    sortMode,
    soundCue = null,
  } = params;
  const deck = createDoubleDeck();
  const cardsPerPlayer = mode === 'simple' ? 13 : 14;
  const hands: Card[][] = [];
  let cursor = 0;

  for (let i = 0; i < players.length; i++) {
    const raw = deck.slice(cursor, cursor + cardsPerPlayer);
    hands.push(
      i === 0
        ? sortHand(raw, sortMode === 'manual' ? 'suit' : sortMode)
        : raw
    );
    cursor += cardsPerPlayer;
  }

  const firstDiscard = deck[cursor];
  const stock = deck.slice(cursor + 1);
  const startingPlayer = (roundNumber - 1) % players.length;

  return {
    phase: 'PLAYING',
    roundNumber,
    players,
    hands,
    stock,
    discard: [firstDiscard],
    tableMelds: [],
    hasOpened: players.map(() => false),
    openedWith: players.map(() => null),
    highestOpeningScore: null,
    lastOpenerIndex: null,
    activePlayer: startingPlayer,
    turnStep: 'DRAW',
    isInitialTapisCard: mode !== 'simple',
    drawnFromDiscardId: null,
    mustOpenWithDiscardId: null,
    lastDrawnCardId: null,
    speech: {},
    cumulativePenalty,
    roundsWon,
    roundResult: null,
    revealWinnerIndex: null,
    revealMeldIds: [],
    soundCue,
  };
}

function enterRevealState(
  prev: TableState,
  winnerIndex: number,
  finalHands: Card[][],
  highlightMeldIds: string[],
  speechNote?: string
): TableState {
  return {
    ...prev,
    hands: finalHands,
    phase: 'ROUND_REVEAL',
    isInitialTapisCard: false,
    drawnFromDiscardId: null,
    mustOpenWithDiscardId: null,
    lastDrawnCardId: null,
    revealWinnerIndex: winnerIndex,
    revealMeldIds: Array.from(new Set(highlightMeldIds)),
    speech: {
      ...prev.speech,
      [winnerIndex]: speechNote ?? 'Étale toute sa main !',
    },
    soundCue: nextSoundCue(prev, 'open72'),
  };
}

function finishRoundState(
  prev: TableState,
  winnerIndex: number,
  finalHands: Card[][],
  totalRounds: TotalRounds,
  mode: GameMode
): TableState {
  const nextCumulative = [...prev.cumulativePenalty];
  const nextRoundsWon = [...prev.roundsWon];
  nextRoundsWon[winnerIndex] += 1;

  const standings: PlayerRoundScore[] = prev.players.map((p, idx) => {
    const isWinner = idx === winnerIndex;
    const penalty =
      mode === 'simple' || isWinner ? 0 : computeHandPenalty(finalHands[idx]);
    nextCumulative[idx] += penalty;

    return {
      playerIndex: idx,
      name: p.name,
      isHuman: p.isHuman,
      isWinner,
      hasOpened: prev.hasOpened[idx],
      openedWith: prev.openedWith[idx],
      cardsRemaining: finalHands[idx].length,
      penaltyPoints: penalty,
      cumulativePenalty: nextCumulative[idx],
      roundsWon: nextRoundsWon[idx],
    };
  });

  const roundResult: RoundResult = {
    roundNumber: prev.roundNumber,
    winnerIndex,
    winnerName: prev.players[winnerIndex].name,
    highestOpeningScore: mode === 'simple' ? null : prev.highestOpeningScore,
    standings,
  };

  return {
    ...prev,
    hands: finalHands,
    phase: prev.roundNumber >= totalRounds ? 'GAME_OVER' : 'ROUND_SUMMARY',
    lastDrawnCardId: null,
    revealWinnerIndex: null,
    cumulativePenalty: nextCumulative,
    roundsWon: nextRoundsWon,
    roundResult,
    soundCue: nextSoundCue(prev, winnerIndex === 0 ? 'round_win' : 'round_lose'),
  };
}

function refillStockIfEmpty(
  stock: Card[],
  discard: Card[]
): {
  nextStock: Card[];
  nextDiscard: Card[];
} {
  if (stock.length > 0) {
    return { nextStock: stock, nextDiscard: discard };
  }
  if (discard.length <= 1) {
    return { nextStock: [], nextDiscard: discard };
  }
  const topDiscard = discard[discard.length - 1];
  const pool = [...discard.slice(0, -1)];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return { nextStock: pool, nextDiscard: [topDiscard] };
}

export function useRami72Game(params: {
  mode?: GameMode;
  playerCount: PlayerCount;
  totalRounds: TotalRounds;
  difficulty: Difficulty;
}) {
  const { playerCount, totalRounds, difficulty } = params;
  const gameMode: GameMode = params.mode ?? 'rami72';
  const isSimple = gameMode === 'simple';

  const [sortMode, setSortMode] = useState<SortMode>('suit');
  const [state, setState] = useState<TableState>(() => {
    const players = buildPlayersForCount(playerCount);
    return dealNewRound({
      mode: gameMode,
      roundNumber: 1,
      players,
      cumulativePenalty: players.map(() => 0),
      roundsWon: players.map(() => 0),
      sortMode: 'suit',
    });
  });

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [stagedMelds, setStagedMelds] = useState<TableMeld[]>([]);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() =>
    ramiAudio.isEnabled()
  );
  const [rulesOpen, setRulesOpen] = useState(false);

  // Trigger audio cues outside React state updater functions
  useEffect(() => {
    const cue = state.soundCue;
    if (!cue) return;
    switch (cue.kind) {
      case 'snap':
        ramiAudio.playCardSnap();
        break;
      case 'deal':
        ramiAudio.playDeal();
        break;
      case 'meld':
        ramiAudio.playMeld();
        break;
      case 'open72':
        ramiAudio.playOpen72();
        break;
      case 'round_win':
        ramiAudio.playRoundEnd(true);
        break;
      case 'round_lose':
        ramiAudio.playRoundEnd(false);
        break;
    }
  }, [state.soundCue]);

  const toggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      ramiAudio.setEnabled(next);
      return next;
    });
  }, []);

  const humanHand = state.hands[0];
  const isHumanTurn = state.phase === 'PLAYING' && state.activePlayer === 0;
  const isHumanDraw = isHumanTurn && state.turnStep === 'DRAW';
  const isHumanPlay = isHumanTurn && state.turnStep === 'PLAY_OR_DISCARD';
  const humanOpened = state.hasOpened[0];
  const requiredThreshold = getRequiredThreshold(state.highestOpeningScore);

  const stagedCardIds = useMemo(() => {
    const ids = new Set<string>();
    for (const m of stagedMelds) {
      for (const s of m.slots) ids.add(s.card.id);
    }
    return ids;
  }, [stagedMelds]);

  const visibleHumanHand = useMemo(
    () => humanHand.filter((c) => !stagedCardIds.has(c.id)),
    [humanHand, stagedCardIds]
  );

  const selectedCards = useMemo(
    () => visibleHumanHand.filter((c) => selectedIds.has(c.id)),
    [visibleHumanHand, selectedIds]
  );

  const selectedMeldBundle = useMemo<{
    melds: TableMeld[];
    totalPoints: number;
  } | null>(() => {
    if (!isHumanPlay || selectedCards.length < 3) return null;
    const single = validateMeld(selectedCards, 0);
    if (single) {
      return { melds: [single], totalPoints: single.points };
    }
    if (selectedCards.length >= 6) {
      const best = isSimple
        ? findBestCoverageMelds(selectedCards, 0)
        : findBestDisjointMelds(selectedCards, 0);
      if (
        best.melds.length > 0 &&
        best.usedCardIds.size === selectedCards.length
      ) {
        return { melds: best.melds, totalPoints: best.totalPoints };
      }
    }
    return null;
  }, [isHumanPlay, selectedCards, isSimple]);

  const autoCompleteBundle = useMemo<{
    melds: TableMeld[];
    totalPoints: number;
    remainingCount: number;
    discardCard?: Card | null;
  } | null>(() => {
    if (!isHumanPlay) return null;
    if (isSimple) {
      if (humanHand.length < 3) return null;
      const win = findSimpleWinSolution(humanHand, 0, state.drawnFromDiscardId);
      if (!win.canWin) return null;
      return {
        melds: win.melds,
        totalPoints: 0,
        remainingCount: win.discardCard ? 1 : 0,
        discardCard: win.discardCard,
      };
    }

    if (stagedMelds.length > 0 || visibleHumanHand.length < 4) {
      return null;
    }
    const maxLayCards = Math.min(MAX_OPENING_CARDS, visibleHumanHand.length - 1);
    let best = humanOpened
      ? findBestDisjointMelds(visibleHumanHand, 0, maxLayCards)
      : findBestOpeningMelds(
          visibleHumanHand,
          0,
          requiredThreshold,
          state.mustOpenWithDiscardId
        );
    if (
      humanOpened &&
      visibleHumanHand.length - best.usedCardIds.size !== 1
    ) {
      const cov = findBestCoverageMelds(visibleHumanHand, 0, maxLayCards);
      if (visibleHumanHand.length - cov.usedCardIds.size === 1) {
        best = cov;
      }
    }
    if (best.melds.length === 0 || best.usedCardIds.size > MAX_OPENING_CARDS) {
      return null;
    }
    const remainingCount = visibleHumanHand.length - best.usedCardIds.size;
    if (remainingCount !== 1) return null;
    return {
      melds: best.melds,
      totalPoints: best.totalPoints,
      remainingCount,
    };
  }, [
    isHumanPlay,
    isSimple,
    humanHand,
    state.drawnFromDiscardId,
    state.mustOpenWithDiscardId,
    stagedMelds.length,
    visibleHumanHand,
    humanOpened,
    requiredThreshold,
  ]);

  const forcedDiscardOpeningBundle = useMemo<{
    melds: TableMeld[];
    totalPoints: number;
  } | null>(() => {
    if (
      !isHumanPlay ||
      isSimple ||
      humanOpened ||
      !state.mustOpenWithDiscardId ||
      stagedMelds.length > 0
    ) {
      return null;
    }
    const best = findBestOpeningMelds(
      visibleHumanHand,
      0,
      requiredThreshold,
      state.mustOpenWithDiscardId
    );
    if (best.melds.length === 0) return null;
    return { melds: best.melds, totalPoints: best.totalPoints };
  }, [
    isHumanPlay,
    isSimple,
    humanOpened,
    state.mustOpenWithDiscardId,
    stagedMelds.length,
    visibleHumanHand,
    requiredThreshold,
  ]);

  const stagedTotalPoints = useMemo(
    () => stagedMelds.reduce((sum, m) => sum + m.points, 0),
    [stagedMelds]
  );

  const extendableMeldIds = useMemo(() => {
    const ids = new Set<string>();
    if (
      isSimple ||
      !isHumanPlay ||
      !humanOpened ||
      selectedCards.length === 0 ||
      visibleHumanHand.length - selectedCards.length < 1
    ) {
      return ids;
    }
    for (const meld of state.tableMelds) {
      if (tryExtendTableMeld(meld, selectedCards) !== null) {
        ids.add(meld.id);
      }
    }
    return ids;
  }, [
    isSimple,
    isHumanPlay,
    humanOpened,
    selectedCards,
    visibleHumanHand.length,
    state.tableMelds,
  ]);

  const swappableMeldIds = useMemo(() => {
    const ids = new Set<string>();
    if (isSimple || !isHumanPlay || !humanOpened || selectedCards.length !== 1) {
      return ids;
    }
    const single = selectedCards[0];
    if (single.isJoker) return ids;
    for (const meld of state.tableMelds) {
      if (trySwapJokerInMeld(meld, single) !== null) {
        ids.add(meld.id);
      }
    }
    return ids;
  }, [isSimple, isHumanPlay, humanOpened, selectedCards, state.tableMelds]);

  const handleChangeSortMode = useCallback((mode: SortMode) => {
    setSortMode(mode);
    if (mode === 'manual') return;
    setState((prev) => {
      const nextHands = [...prev.hands];
      nextHands[0] = sortHand(nextHands[0], mode);
      return { ...prev, hands: nextHands };
    });
  }, []);

  const reorderHandCard = useCallback(
    (fromCardId: string, toCardId: string) => {
      if (fromCardId === toCardId || state.phase !== 'PLAYING') return;
      setSortMode('manual');
      setState((prev) => {
        const hand = [...prev.hands[0]];
        const fromIdx = hand.findIndex((c) => c.id === fromCardId);
        const toIdx = hand.findIndex((c) => c.id === toCardId);
        if (fromIdx === -1 || toIdx === -1) return prev;
        const [moved] = hand.splice(fromIdx, 1);
        hand.splice(toIdx, 0, moved);
        const nextHands = [...prev.hands];
        nextHands[0] = hand;
        return { ...prev, hands: nextHands };
      });
    },
    [state.phase]
  );

  const nudgeHandCard = useCallback(
    (cardId: string, delta: -1 | 1) => {
      const visIdx = visibleHumanHand.findIndex((c) => c.id === cardId);
      if (visIdx === -1) return;
      const neighbor = visibleHumanHand[visIdx + delta];
      if (!neighbor) return;
      reorderHandCard(cardId, neighbor.id);
    },
    [visibleHumanHand, reorderHandCard]
  );

  const toggleSelectCard = useCallback(
    (cardId: string) => {
      if (!isHumanPlay) return;
      setFeedbackMessage(null);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(cardId)) next.delete(cardId);
        else next.add(cardId);
        return next;
      });
    },
    [isHumanPlay]
  );

  const handleHumanDraw = useCallback(
    (source: 'stock' | 'discard') => {
      if (!isHumanDraw) return;
      setFeedbackMessage(null);
      setSelectedIds(new Set());
      if (!isSimple) setStagedMelds([]);

      setState((prev) => {
        if (
          prev.phase !== 'PLAYING' ||
          prev.activePlayer !== 0 ||
          prev.turnStep !== 'DRAW'
        ) {
          return prev;
        }

        if (source === 'discard') {
          const top = prev.discard[prev.discard.length - 1];
          const needsSecondaryOpen =
            !isSimple && !prev.isInitialTapisCard && !prev.hasOpened[0];
          const canOpenUsingDiscard =
            needsSecondaryOpen &&
            top !== undefined &&
            findBestOpeningMelds(
              [...prev.hands[0], top],
              0,
              getRequiredThreshold(prev.highestOpeningScore),
              top.id
            ).melds.length > 0;

          if (
            !canPlayerDrawDiscard({
              isSimple,
              isInitialTapisCard: prev.isInitialTapisCard,
              hasOpened: prev.hasOpened[0],
              hasTopDiscard: prev.discard.length > 0,
              canOpenUsingDiscard,
              handSize: prev.hands[0].length,
            })
          ) {
            return prev;
          }
          const drawn = top;
          const nextDiscard = prev.discard.slice(0, -1);
          const nextHands = [...prev.hands];
          nextHands[0] = sortHand([...nextHands[0], drawn], sortMode);
          return {
            ...prev,
            hands: nextHands,
            discard: nextDiscard,
            turnStep: 'PLAY_OR_DISCARD',
            isInitialTapisCard: false,
            drawnFromDiscardId: drawn.id,
            mustOpenWithDiscardId: needsSecondaryOpen ? drawn.id : null,
            lastDrawnCardId: drawn.id,
            speech: {
              ...prev.speech,
              0: needsSecondaryOpen
                ? `Prend ${formatCardShort(drawn)} (étalage)`
                : `Prend ${formatCardShort(drawn)}`,
            },
            soundCue: nextSoundCue(prev, 'snap'),
          };
        }

        const { nextStock, nextDiscard } = refillStockIfEmpty(
          prev.stock,
          prev.discard
        );
        if (nextStock.length === 0) {
          let bestIdx = 0;
          let bestMetric = Infinity;
          prev.hands.forEach((h, i) => {
            const metric = isSimple
              ? h.length - findBestCoverageMelds(h, i).usedCardIds.size
              : computeHandPenalty(h);
            if (metric < bestMetric) {
              bestMetric = metric;
              bestIdx = i;
            }
          });
          return finishRoundState(prev, bestIdx, prev.hands, totalRounds, gameMode);
        }

        const drawn = nextStock[nextStock.length - 1];
        const remainingStock = nextStock.slice(0, -1);
        const nextHands = [...prev.hands];
        nextHands[0] = sortHand([...nextHands[0], drawn], sortMode);
        return {
          ...prev,
          hands: nextHands,
          stock: remainingStock,
          discard: nextDiscard,
          turnStep: 'PLAY_OR_DISCARD',
          drawnFromDiscardId: null,
          mustOpenWithDiscardId: null,
          lastDrawnCardId: drawn.id,
          speech: { ...prev.speech, 0: 'Pioche' },
          soundCue: nextSoundCue(prev, 'snap'),
        };
      });
    },
    [isHumanDraw, isSimple, gameMode, sortMode, totalRounds]
  );

  const handleCancelDiscardDrawForOpen = useCallback(() => {
    if (!isHumanPlay || !state.mustOpenWithDiscardId) return;
    setStagedMelds([]);
    setSelectedIds(new Set());
    setFeedbackMessage(null);

    setState((prev) => {
      const targetId = prev.mustOpenWithDiscardId;
      if (
        prev.phase !== 'PLAYING' ||
        prev.activePlayer !== 0 ||
        prev.turnStep !== 'PLAY_OR_DISCARD' ||
        !targetId
      ) {
        return prev;
      }
      const returnedCard = prev.hands[0].find((c) => c.id === targetId);
      if (!returnedCard) return prev;
      const nextHands = [...prev.hands];
      nextHands[0] = prev.hands[0].filter((c) => c.id !== targetId);
      return {
        ...prev,
        hands: nextHands,
        discard: [...prev.discard, returnedCard],
        turnStep: 'DRAW',
        drawnFromDiscardId: null,
        mustOpenWithDiscardId: null,
        lastDrawnCardId: null,
        speech: { ...prev.speech, 0: '' },
        soundCue: nextSoundCue(prev, 'snap'),
      };
    });
  }, [isHumanPlay, state.mustOpenWithDiscardId]);

  const handleStageSelectedMeld = useCallback(() => {
    if (!selectedMeldBundle) return;
    if (!isSimple) {
      const nextStagedCount = stagedCardIds.size + selectedCards.length;
      if (
        nextStagedCount > MAX_OPENING_CARDS ||
        humanHand.length - nextStagedCount < 1
      ) {
        setFeedbackMessage(
          `L'étalage ne peut pas dépasser ${MAX_OPENING_CARDS} cartes (gardez au moins 1 carte à défausser).`
        );
        return;
      }
    }
    ramiAudio.playCardSnap();
    setStagedMelds((prev) => [...prev, ...selectedMeldBundle.melds]);
    setSelectedIds(new Set());
    setFeedbackMessage(null);
  }, [
    selectedMeldBundle,
    isSimple,
    stagedCardIds.size,
    selectedCards.length,
    humanHand.length,
  ]);

  const handleUnstageMeld = useCallback((meldId: string) => {
    setStagedMelds((prev) => prev.filter((m) => m.id !== meldId));
    setFeedbackMessage(null);
  }, []);

  const handleClearStaging = useCallback(() => {
    setStagedMelds([]);
    setSelectedIds(new Set());
    setFeedbackMessage(null);
  }, []);

  const handleSimpleWin = useCallback(
    (meldsToLay: TableMeld[], discardCard: Card | null = null) => {
      if (!isSimple || !isHumanPlay || meldsToLay.length === 0) return;

      if (
        discardCard &&
        state.drawnFromDiscardId === discardCard.id &&
        state.hands[0].length > 1
      ) {
        setFeedbackMessage(
          'Vous ne pouvez pas défausser immédiatement la carte prise sur le tapis.'
        );
        return;
      }

      const usedIds = new Set<string>();
      for (const m of meldsToLay) {
        for (const s of m.slots) usedIds.add(s.card.id);
      }
      if (discardCard) usedIds.add(discardCard.id);

      const coversWholeHand = state.hands[0].every((c) => usedIds.has(c.id));
      if (!coversWholeHand) {
        setFeedbackMessage(
          'Toutes vos cartes doivent être combinées (ou 13 combinées + 1 défausse).'
        );
        return;
      }

      setStagedMelds([]);
      setSelectedIds(new Set());
      setFeedbackMessage(null);

      setState((prev) => {
        const nextHands = [...prev.hands];
        nextHands[0] = [];
        const nextDiscard = discardCard
          ? [...prev.discard, discardCard]
          : prev.discard;
        const nextTableMelds = [...prev.tableMelds, ...meldsToLay];

        return enterRevealState(
          {
            ...prev,
            hands: nextHands,
            discard: nextDiscard,
            tableMelds: nextTableMelds,
            lastDrawnCardId: null,
          },
          0,
          nextHands,
          meldsToLay.map((m) => m.id),
          discardCard
            ? `Étale toute sa main · Jette ${formatCardShort(discardCard)} !`
            : 'Étale toute sa main et gagne !'
        );
      });
    },
    [isSimple, isHumanPlay, state.drawnFromDiscardId, state.hands]
  );

  const handleCommitMelds = useCallback(
    (meldsToCommit: TableMeld[], isOpening: boolean) => {
      const totalPts = meldsToCommit.reduce((sum, m) => sum + m.points, 0);
      const usedIds = new Set<string>();
      for (const m of meldsToCommit) {
        for (const s of m.slots) usedIds.add(s.card.id);
      }

      if (
        usedIds.size > MAX_OPENING_CARDS ||
        state.hands[0].length - usedIds.size < 1
      ) {
        setFeedbackMessage(
          `Vous devez garder au moins 1 carte à défausser (étalage limité à ${MAX_OPENING_CARDS} cartes maximum).`
        );
        return;
      }

      if (isOpening) {
        const openingCheck = validateOpeningMelds(
          meldsToCommit,
          requiredThreshold,
          state.mustOpenWithDiscardId
        );
        if (!openingCheck.valid) {
          setFeedbackMessage(
            openingCheck.reason ??
              `Conditions d'ouverture non remplies (${totalPts}/${requiredThreshold} pts).`
          );
          return;
        }
      }

      setStagedMelds([]);
      setSelectedIds(new Set());
      setFeedbackMessage(null);

      setState((prev) => {
        if (
          usedIds.size > MAX_OPENING_CARDS ||
          prev.hands[0].length - usedIds.size < 1
        ) {
          return prev;
        }
        const nextHands = [...prev.hands];
        nextHands[0] = nextHands[0].filter((c) => !usedIds.has(c.id));

        const nextHasOpened = [...prev.hasOpened];
        const nextOpenedWith = [...prev.openedWith];
        let nextHighest = prev.highestOpeningScore;
        let nextLastOpener = prev.lastOpenerIndex;

        if (isOpening) {
          nextHasOpened[0] = true;
          nextOpenedWith[0] = totalPts;
          if (
            prev.highestOpeningScore === null
              ? totalPts >= INITIAL_THRESHOLD
              : totalPts > prev.highestOpeningScore
          ) {
            nextHighest = totalPts;
            nextLastOpener = 0;
          }
        }

        const nextTableMelds = [...prev.tableMelds, ...meldsToCommit];
        const isFullHandUnderThreshold =
          isOpening &&
          usedIds.size === MAX_OPENING_CARDS &&
          totalPts < requiredThreshold;
        return {
          ...prev,
          hands: nextHands,
          tableMelds: nextTableMelds,
          hasOpened: nextHasOpened,
          openedWith: nextOpenedWith,
          highestOpeningScore: nextHighest,
          lastOpenerIndex: nextLastOpener,
          mustOpenWithDiscardId: isOpening ? null : prev.mustOpenWithDiscardId,
          lastDrawnCardId:
            prev.lastDrawnCardId && usedIds.has(prev.lastDrawnCardId)
              ? null
              : prev.lastDrawnCardId,
          speech: {
            ...prev.speech,
            0: isOpening
              ? isFullHandUnderThreshold
                ? `Étale 14 cartes (${totalPts} pts) !`
                : `Étale ${totalPts} pts !`
              : `Pose +${totalPts} pts`,
          },
          soundCue: nextSoundCue(prev, isOpening ? 'open72' : 'meld'),
        };
      });
    },
    [requiredThreshold, state.mustOpenWithDiscardId, state.hands]
  );

  const handleClickTableMeld = useCallback(
    (meld: TableMeld) => {
      if (!isHumanPlay || !humanOpened || selectedCards.length === 0) return;

      if (selectedCards.length === 1 && swappableMeldIds.has(meld.id)) {
        const card = selectedCards[0];
        const swapRes = trySwapJokerInMeld(meld, card);
        if (swapRes) {
          setSelectedIds(new Set());
          setFeedbackMessage('Joker récupéré dans votre main !');

          setState((prev) => {
            const nextHands = [...prev.hands];
            nextHands[0] = sortHand(
              [
                ...nextHands[0].filter((c) => c.id !== card.id),
                swapRes.retrievedJoker,
              ],
              sortMode
            );
            const nextTableMelds = prev.tableMelds.map((m) =>
              m.id === meld.id ? swapRes.updatedMeld : m
            );
            return {
              ...prev,
              hands: nextHands,
              tableMelds: nextTableMelds,
              lastDrawnCardId:
                prev.lastDrawnCardId === card.id ? null : prev.lastDrawnCardId,
              speech: { ...prev.speech, 0: 'Récupère un Joker' },
              soundCue: nextSoundCue(prev, 'open72'),
            };
          });
          return;
        }
      }

      if (extendableMeldIds.has(meld.id)) {
        if (state.hands[0].length - selectedCards.length < 1) {
          setFeedbackMessage(
            'Vous devez garder au moins 1 carte à défausser.'
          );
          return;
        }
        const extended = tryExtendTableMeld(meld, selectedCards);
        if (extended) {
          const usedIds = new Set(selectedCards.map((c) => c.id));
          setSelectedIds(new Set());
          setFeedbackMessage(null);

          setState((prev) => {
            if (prev.hands[0].length - usedIds.size < 1) return prev;
            const nextHands = [...prev.hands];
            nextHands[0] = nextHands[0].filter((c) => !usedIds.has(c.id));
            const nextTableMelds = prev.tableMelds.map((m) =>
              m.id === meld.id ? extended : m
            );
            return {
              ...prev,
              hands: nextHands,
              tableMelds: nextTableMelds,
              lastDrawnCardId:
                prev.lastDrawnCardId && usedIds.has(prev.lastDrawnCardId)
                  ? null
                  : prev.lastDrawnCardId,
              speech: { ...prev.speech, 0: 'Complète le tapis' },
              soundCue: nextSoundCue(prev, 'meld'),
            };
          });
        }
      }
    },
    [
      isHumanPlay,
      humanOpened,
      selectedCards,
      swappableMeldIds,
      extendableMeldIds,
      sortMode,
      state.hands,
    ]
  );

  const handleHumanDiscard = useCallback(() => {
    if (!isHumanPlay) return;
    if (!isSimple && state.mustOpenWithDiscardId) {
      setFeedbackMessage(
        'Vous devez étaler sur le coup avec la carte prise sur le tapis (≥ 72 pts ou 14 cartes) ou la remettre sur le tapis.'
      );
      return;
    }
    if (!isSimple && stagedMelds.length > 0) {
      setFeedbackMessage(
        'Étalez votre pose préparée ou cliquez sur « Annuler » avant de défausser.'
      );
      return;
    }
    if (selectedCards.length !== 1) return;

    const card = selectedCards[0];
    if (state.drawnFromDiscardId === card.id && state.hands[0].length > 1) {
      setFeedbackMessage(
        'Vous ne pouvez pas défausser immédiatement la carte prise dans la défausse.'
      );
      return;
    }

    if (
      isSimple &&
      stagedMelds.length > 0 &&
      visibleHumanHand.length === 1 &&
      visibleHumanHand[0].id === card.id
    ) {
      handleSimpleWin(stagedMelds, card);
      return;
    }

    setSelectedIds(new Set());
    setFeedbackMessage(null);

    setState((prev) => {
      const nextHands = [...prev.hands];
      nextHands[0] = nextHands[0].filter((c) => c.id !== card.id);
      const nextDiscard = [...prev.discard, card];

      if (nextHands[0].length === 0) {
        return enterRevealState(
          { ...prev, discard: nextDiscard },
          0,
          nextHands,
          [],
          `Jette ${formatCardShort(card)} et ferme !`
        );
      }

      return {
        ...prev,
        hands: nextHands,
        discard: nextDiscard,
        activePlayer: (prev.activePlayer + 1) % prev.players.length,
        turnStep: 'DRAW',
        isInitialTapisCard: false,
        drawnFromDiscardId: null,
        mustOpenWithDiscardId: null,
        lastDrawnCardId: null,
        speech: { ...prev.speech, 0: `Défausse ${formatCardShort(card)}` },
        soundCue: nextSoundCue(prev, 'snap'),
      };
    });
  }, [
    isHumanPlay,
    isSimple,
    state.mustOpenWithDiscardId,
    stagedMelds,
    visibleHumanHand,
    handleSimpleWin,
    selectedCards,
    state.drawnFromDiscardId,
    state.hands,
  ]);

  // AI Effect 1: AI Draw step
  useEffect(() => {
    if (
      state.phase !== 'PLAYING' ||
      state.activePlayer === 0 ||
      state.turnStep !== 'DRAW'
    ) {
      return;
    }

    const aiIdx = state.activePlayer;
    const timer = window.setTimeout(() => {
      setState((prev) => {
        if (
          prev.phase !== 'PLAYING' ||
          prev.activePlayer !== aiIdx ||
          prev.turnStep !== 'DRAW'
        ) {
          return prev;
        }

        const topDiscard =
          prev.discard.length > 0 ? prev.discard[prev.discard.length - 1] : null;
        const req = getRequiredThreshold(prev.highestOpeningScore);

        const aiNeedsSecondaryOpen =
          !isSimple && !prev.isInitialTapisCard && !prev.hasOpened[aiIdx];
        const aiCanDrawDiscard = canPlayerDrawDiscard({
          isSimple,
          isInitialTapisCard: prev.isInitialTapisCard,
          hasOpened: prev.hasOpened[aiIdx],
          hasTopDiscard: topDiscard !== null,
          canOpenUsingDiscard: aiNeedsSecondaryOpen,
          handSize: prev.hands[aiIdx].length,
        });
        const source = isSimple
          ? decideSimpleAIDrawSource({
              hand: prev.hands[aiIdx],
              topDiscard,
              playerIndex: aiIdx,
              difficulty,
            })
          : decideAIDrawSource({
              hand: prev.hands[aiIdx],
              topDiscard,
              hasOpened: prev.hasOpened[aiIdx],
              tableMelds: prev.tableMelds,
              playerIndex: aiIdx,
              requiredThreshold: req,
              difficulty,
              canDrawDiscard: aiCanDrawDiscard,
              mustOpenWithDiscard: aiNeedsSecondaryOpen,
            });

        if (source === 'discard' && topDiscard && (isSimple || aiCanDrawDiscard)) {
          const nextHands = [...prev.hands];
          nextHands[aiIdx] = [...nextHands[aiIdx], topDiscard];
          return {
            ...prev,
            hands: nextHands,
            discard: prev.discard.slice(0, -1),
            turnStep: 'PLAY_OR_DISCARD',
            isInitialTapisCard: false,
            drawnFromDiscardId: topDiscard.id,
            mustOpenWithDiscardId: aiNeedsSecondaryOpen ? topDiscard.id : null,
            speech: {
              ...prev.speech,
              [aiIdx]: aiNeedsSecondaryOpen
                ? `Prend ${formatCardShort(topDiscard)} (étalage)`
                : `Prend ${formatCardShort(topDiscard)}`,
            },
            soundCue: nextSoundCue(prev, 'snap'),
          };
        }

        const { nextStock, nextDiscard } = refillStockIfEmpty(
          prev.stock,
          prev.discard
        );
        if (nextStock.length === 0) {
          let bestIdx = 0;
          let bestMetric = Infinity;
          prev.hands.forEach((h, i) => {
            const metric = isSimple
              ? h.length - findBestCoverageMelds(h, i).usedCardIds.size
              : computeHandPenalty(h);
            if (metric < bestMetric) {
              bestMetric = metric;
              bestIdx = i;
            }
          });
          return finishRoundState(prev, bestIdx, prev.hands, totalRounds, gameMode);
        }

        const drawn = nextStock[nextStock.length - 1];
        const nextHands = [...prev.hands];
        nextHands[aiIdx] = [...nextHands[aiIdx], drawn];

        return {
          ...prev,
          hands: nextHands,
          stock: nextStock.slice(0, -1),
          discard: nextDiscard,
          turnStep: 'PLAY_OR_DISCARD',
          drawnFromDiscardId: null,
          mustOpenWithDiscardId: null,
          speech: { ...prev.speech, [aiIdx]: 'Pioche' },
          soundCue: nextSoundCue(prev, 'snap'),
        };
      });
    }, 640);

    return () => window.clearTimeout(timer);
  }, [
    state.phase,
    state.activePlayer,
    state.turnStep,
    difficulty,
    totalRounds,
    isSimple,
    gameMode,
  ]);

  // AI Effect 2: AI Play Melds / Extend / Discard step
  useEffect(() => {
    if (
      state.phase !== 'PLAYING' ||
      state.activePlayer === 0 ||
      state.turnStep !== 'PLAY_OR_DISCARD'
    ) {
      return;
    }

    const aiIdx = state.activePlayer;
    const timer = window.setTimeout(() => {
      setState((prev) => {
        if (
          prev.phase !== 'PLAYING' ||
          prev.activePlayer !== aiIdx ||
          prev.turnStep !== 'PLAY_OR_DISCARD'
        ) {
          return prev;
        }

        let hand = [...prev.hands[aiIdx]];
        let tableMelds = [...prev.tableMelds];

        if (isSimple) {
          const win = findSimpleWinSolution(hand, aiIdx, prev.drawnFromDiscardId);
          if (win.canWin) {
            const nextHands = [...prev.hands];
            nextHands[aiIdx] = [];
            const nextTableMelds = [...tableMelds, ...win.melds];
            const nextDiscard = win.discardCard
              ? [...prev.discard, win.discardCard]
              : prev.discard;
            return enterRevealState(
              {
                ...prev,
                hands: nextHands,
                tableMelds: nextTableMelds,
                discard: nextDiscard,
              },
              aiIdx,
              nextHands,
              win.melds.map((m) => m.id),
              win.discardCard
                ? `Étale toute sa main · Jette ${formatCardShort(win.discardCard)}`
                : 'Étale toute sa main !'
            );
          }

          const discardCard = chooseSimpleAIDiscard({
            hand,
            forbiddenDiscardId: prev.drawnFromDiscardId,
            difficulty,
            playerIndex: aiIdx,
            discardPile: prev.discard,
          });
          const remaining = hand.filter((c) => c.id !== discardCard.id);
          const nextHands = [...prev.hands];
          nextHands[aiIdx] = remaining;
          return {
            ...prev,
            hands: nextHands,
            discard: [...prev.discard, discardCard],
            activePlayer: (aiIdx + 1) % prev.players.length,
            turnStep: 'DRAW',
            isInitialTapisCard: false,
            drawnFromDiscardId: null,
            speech: {
              ...prev.speech,
              [aiIdx]: `Défausse ${formatCardShort(discardCard)}`,
            },
            soundCue: nextSoundCue(prev, 'snap'),
          };
        }

        const nextHasOpened = [...prev.hasOpened];
        const nextOpenedWith = [...prev.openedWith];
        let nextHighest = prev.highestOpeningScore;
        let nextLastOpener = prev.lastOpenerIndex;
        let actionNote = '';
        let cueKind: SoundCueKind = 'snap';
        const changedMeldIds: string[] = [];

        // 1. If not opened yet -> check if AI can open legally (standard >= req OR full-hand 14 cards)
        if (!nextHasOpened[aiIdx]) {
          const req = getRequiredThreshold(nextHighest);
          const best = findBestOpeningMelds(
            hand,
            aiIdx,
            req,
            prev.mustOpenWithDiscardId
          );
          if (
            best.melds.length > 0 &&
            best.usedCardIds.size <= MAX_OPENING_CARDS &&
            hand.length - best.usedCardIds.size >= 1
          ) {
            const isFullHandUnderReq =
              best.usedCardIds.size === MAX_OPENING_CARDS && best.totalPoints < req;
            hand = hand.filter((c) => !best.usedCardIds.has(c.id));
            tableMelds = [...tableMelds, ...best.melds];
            changedMeldIds.push(...best.melds.map((m) => m.id));
            nextHasOpened[aiIdx] = true;
            nextOpenedWith[aiIdx] = best.totalPoints;
            if (
              nextHighest === null
                ? best.totalPoints >= INITIAL_THRESHOLD
                : best.totalPoints > nextHighest
            ) {
              nextHighest = best.totalPoints;
              nextLastOpener = aiIdx;
            }
            actionNote = isFullHandUnderReq
              ? `Étale 14 cartes (${best.totalPoints} pts) !`
              : `Étale ${best.totalPoints} pts !`;
            cueKind = 'open72';
          }
        }

        // 2. If opened -> swap jokers (Maître/Salon), lay down new melds, extend existing table melds
        // Toujours garder au moins 1 carte en main à défausser (étalage <= 14 cartes)
        if (nextHasOpened[aiIdx] && hand.length > 1) {
          if (difficulty !== 'detente') {
            let swappedAny = true;
            while (swappedAny && hand.length > 0) {
              swappedAny = false;
              for (let mIdx = 0; mIdx < tableMelds.length; mIdx++) {
                for (let cIdx = 0; cIdx < hand.length; cIdx++) {
                  const res = trySwapJokerInMeld(tableMelds[mIdx], hand[cIdx]);
                  if (res) {
                    tableMelds[mIdx] = res.updatedMeld;
                    changedMeldIds.push(res.updatedMeld.id);
                    hand.splice(cIdx, 1, res.retrievedJoker);
                    if (!actionNote) actionNote = 'Récupère un Joker';
                    if (cueKind === 'snap') cueKind = 'open72';
                    swappedAny = true;
                    break;
                  }
                }
                if (swappedAny) break;
              }
            }
          }

          if (hand.length >= 4) {
            const maxExtraCards = Math.min(MAX_OPENING_CARDS, hand.length - 1);
            const extra = findBestDisjointMelds(hand, aiIdx, maxExtraCards);
            if (
              extra.melds.length > 0 &&
              hand.length - extra.usedCardIds.size >= 1
            ) {
              hand = hand.filter((c) => !extra.usedCardIds.has(c.id));
              tableMelds = [...tableMelds, ...extra.melds];
              changedMeldIds.push(...extra.melds.map((m) => m.id));
              if (!actionNote) actionNote = `Pose +${extra.totalPoints} pts`;
              if (cueKind === 'snap') cueKind = 'meld';
            }
          }

          if (difficulty !== 'detente') {
            const plan = planLayoffs(hand, tableMelds, 1);
            if (plan.actions.length > 0) {
              tableMelds = plan.melds;
              hand = plan.hand;
              changedMeldIds.push(...plan.actions.map((a) => a.meldId));
              const didSwap = plan.actions.some((a) => a.kind === 'swap');
              if (!actionNote) {
                actionNote = didSwap ? 'Récupère un Joker' : 'Complète le tapis';
              }
              if (cueKind === 'snap') {
                cueKind = didSwap ? 'open72' : 'meld';
              }
            }
          } else {
            let extendedAny = true;
            while (extendedAny && hand.length > 1) {
              extendedAny = false;
              for (let cIdx = 0; cIdx < hand.length; cIdx++) {
                const card = hand[cIdx];
                if (card.isJoker) continue;

                for (let mIdx = 0; mIdx < tableMelds.length; mIdx++) {
                  const extended = tryExtendTableMeld(tableMelds[mIdx], [card]);
                  if (extended) {
                    tableMelds[mIdx] = extended;
                    changedMeldIds.push(extended.id);
                    hand.splice(cIdx, 1);
                    extendedAny = true;
                    if (!actionNote) actionNote = 'Complète le tapis';
                    if (cueKind === 'snap') cueKind = 'meld';
                    break;
                  }
                }
                if (extendedAny) break;
              }
            }
          }
        }

        const nextHands = [...prev.hands];
        nextHands[aiIdx] = hand;

        const baseUpdated: TableState = {
          ...prev,
          hands: nextHands,
          tableMelds,
          hasOpened: nextHasOpened,
          openedWith: nextOpenedWith,
          highestOpeningScore: nextHighest,
          lastOpenerIndex: nextLastOpener,
          mustOpenWithDiscardId: null,
        };

        if (hand.length === 0) {
          return enterRevealState(
            baseUpdated,
            aiIdx,
            nextHands,
            changedMeldIds,
            actionNote || 'Étale toute sa main !'
          );
        }

        const opponentMinHandSize = Math.min(
          ...prev.hands.filter((_, idx) => idx !== aiIdx).map((h) => h.length)
        );
        const discardCard = chooseAIDiscard({
          hand,
          forbiddenDiscardId: prev.drawnFromDiscardId,
          tableMelds,
          difficulty,
          playerIndex: aiIdx,
          discardPile: prev.discard,
          opponentMinHandSize,
        });

        const remainingAfterDiscard = hand.filter((c) => c.id !== discardCard.id);
        nextHands[aiIdx] = remainingAfterDiscard;
        const nextDiscard = [...prev.discard, discardCard];

        if (remainingAfterDiscard.length === 0) {
          return enterRevealState(
            { ...baseUpdated, discard: nextDiscard },
            aiIdx,
            nextHands,
            changedMeldIds,
            actionNote
              ? `${actionNote} · Jette ${formatCardShort(discardCard)}`
              : `Jette ${formatCardShort(discardCard)} et ferme !`
          );
        }

        return {
          ...baseUpdated,
          hands: nextHands,
          discard: nextDiscard,
          activePlayer: (aiIdx + 1) % prev.players.length,
          turnStep: 'DRAW',
          isInitialTapisCard: false,
          drawnFromDiscardId: null,
          mustOpenWithDiscardId: null,
          speech: {
            ...prev.speech,
            [aiIdx]: actionNote
              ? `${actionNote} · Jette ${formatCardShort(discardCard)}`
              : `Défausse ${formatCardShort(discardCard)}`,
          },
          soundCue: nextSoundCue(prev, cueKind),
        };
      });
    }, 780);

    return () => window.clearTimeout(timer);
  }, [state.phase, state.activePlayer, state.turnStep, difficulty, isSimple]);

  // Reveal winner's laid-down hand on the table before declaring the round/match winner
  useEffect(() => {
    if (state.phase !== 'ROUND_REVEAL' || state.revealWinnerIndex === null) {
      return;
    }

    const delayMs = state.revealWinnerIndex === 0 ? 1800 : 2800;
    const timer = window.setTimeout(() => {
      setState((prev) => {
        if (prev.phase !== 'ROUND_REVEAL' || prev.revealWinnerIndex === null) {
          return prev;
        }
        return finishRoundState(
          prev,
          prev.revealWinnerIndex,
          prev.hands,
          totalRounds,
          gameMode
        );
      });
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [state.phase, state.revealWinnerIndex, totalRounds, gameMode]);

  const proceedFromReveal = useCallback(() => {
    setState((prev) => {
      if (prev.phase !== 'ROUND_REVEAL' || prev.revealWinnerIndex === null) {
        return prev;
      }
      return finishRoundState(
        prev,
        prev.revealWinnerIndex,
        prev.hands,
        totalRounds,
        gameMode
      );
    });
  }, [totalRounds, gameMode]);

  // Keyboard shortcuts (Escape clears selection / closes rules, bare R toggles rules)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Escape') {
        if (rulesOpen) setRulesOpen(false);
        else setSelectedIds(new Set());
      } else if (
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        (e.key === 'r' || e.key === 'R')
      ) {
        setRulesOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [rulesOpen]);

  const handleNextRound = useCallback(() => {
    setSelectedIds(new Set());
    setStagedMelds([]);
    setFeedbackMessage(null);
    setState((prev) =>
      dealNewRound({
        mode: gameMode,
        roundNumber: prev.roundNumber + 1,
        players: prev.players,
        cumulativePenalty: prev.cumulativePenalty,
        roundsWon: prev.roundsWon,
        sortMode,
        soundCue: nextSoundCue(prev, 'deal'),
      })
    );
  }, [gameMode, sortMode]);

  const handleRestartMatch = useCallback(() => {
    setSelectedIds(new Set());
    setStagedMelds([]);
    setFeedbackMessage(null);
    const players = buildPlayersForCount(playerCount);
    setState((prev) =>
      dealNewRound({
        mode: gameMode,
        roundNumber: 1,
        players,
        cumulativePenalty: players.map(() => 0),
        roundsWon: players.map(() => 0),
        sortMode,
        soundCue: nextSoundCue(prev, 'deal'),
      })
    );
  }, [gameMode, playerCount, sortMode]);

  const topDiscard =
    state.discard.length > 0 ? state.discard[state.discard.length - 1] : null;

  const stagedOpeningCheck = useMemo<OpeningValidationResult>(
    () =>
      validateOpeningMelds(
        stagedMelds,
        requiredThreshold,
        state.mustOpenWithDiscardId
      ),
    [stagedMelds, requiredThreshold, state.mustOpenWithDiscardId]
  );

  const directOpeningCheck = useMemo<OpeningValidationResult>(
    () =>
      validateOpeningMelds(
        selectedMeldBundle
          ? [...stagedMelds, ...selectedMeldBundle.melds]
          : stagedMelds,
        requiredThreshold,
        state.mustOpenWithDiscardId
      ),
    [
      stagedMelds,
      selectedMeldBundle,
      requiredThreshold,
      state.mustOpenWithDiscardId,
    ]
  );

  const canDirectOpenWithSelection =
    !isSimple &&
    isHumanPlay &&
    !humanOpened &&
    selectedMeldBundle !== null &&
    directOpeningCheck.valid;

  const canCommitStagedOpening =
    !isSimple &&
    isHumanPlay &&
    !humanOpened &&
    stagedMelds.length > 0 &&
    stagedOpeningCheck.valid;

  const canCommitSimpleStagedWin =
    isSimple &&
    isHumanPlay &&
    stagedMelds.length > 0 &&
    (visibleHumanHand.length === 0 ||
      (visibleHumanHand.length === 1 &&
        visibleHumanHand[0].id !== state.drawnFromDiscardId));

  const simpleStagedDiscardCard =
    canCommitSimpleStagedWin && visibleHumanHand.length === 1
      ? visibleHumanHand[0]
      : null;

  const directSimpleWin = useMemo<{
    melds: TableMeld[];
    discardCard: Card | null;
  } | null>(() => {
    if (!isSimple || !isHumanPlay || selectedMeldBundle === null) return null;
    const rem = visibleHumanHand.filter((c) => !selectedIds.has(c.id));
    if (rem.length === 0) {
      return {
        melds: [...stagedMelds, ...selectedMeldBundle.melds],
        discardCard: null,
      };
    }
    if (rem.length === 1 && rem[0].id !== state.drawnFromDiscardId) {
      return {
        melds: [...stagedMelds, ...selectedMeldBundle.melds],
        discardCard: rem[0],
      };
    }
    return null;
  }, [
    isSimple,
    isHumanPlay,
    selectedMeldBundle,
    visibleHumanHand,
    selectedIds,
    stagedMelds,
    state.drawnFromDiscardId,
  ]);

  const canOpenWithSecondaryDiscard = useMemo(() => {
    if (
      !isHumanDraw ||
      isSimple ||
      humanOpened ||
      state.isInitialTapisCard ||
      topDiscard === null
    ) {
      return false;
    }
    return (
      findBestOpeningMelds(
        [...humanHand, topDiscard],
        0,
        requiredThreshold,
        topDiscard.id
      ).melds.length > 0
    );
  }, [
    isHumanDraw,
    isSimple,
    humanOpened,
    state.isInitialTapisCard,
    topDiscard,
    humanHand,
    requiredThreshold,
  ]);

  const mustOpenWithDiscardCard = useMemo(
    () =>
      !isSimple && isHumanPlay && !humanOpened && state.mustOpenWithDiscardId
        ? humanHand.find((c) => c.id === state.mustOpenWithDiscardId) ?? null
        : null,
    [isSimple, isHumanPlay, humanOpened, state.mustOpenWithDiscardId, humanHand]
  );

  const canDiscardSelected =
    isHumanPlay &&
    (isSimple || (stagedMelds.length === 0 && !state.mustOpenWithDiscardId)) &&
    selectedCards.length === 1 &&
    !(
      state.drawnFromDiscardId === selectedCards[0].id &&
      state.hands[0].length > 1
    );

  const canDrawDiscard =
    isHumanDraw &&
    canPlayerDrawDiscard({
      isSimple,
      isInitialTapisCard: state.isInitialTapisCard,
      hasOpened: humanOpened,
      hasTopDiscard: topDiscard !== null,
      canOpenUsingDiscard: canOpenWithSecondaryDiscard,
      handSize: humanHand.length,
    });

  const lastDrawnCard = useMemo(
    () =>
      isHumanPlay && state.lastDrawnCardId
        ? visibleHumanHand.find((c) => c.id === state.lastDrawnCardId) ?? null
        : null,
    [isHumanPlay, state.lastDrawnCardId, visibleHumanHand]
  );

  return {
    state,
    gameMode,
    isSimple,
    sortMode,
    selectedIds,
    stagedMelds,
    feedbackMessage,
    soundEnabled,
    rulesOpen,
    setRulesOpen,
    toggleSound,
    isHumanDraw,
    isHumanPlay,
    humanOpened,
    requiredThreshold,
    visibleHumanHand,
    selectedCards,
    selectedMeldBundle,
    autoCompleteBundle,
    forcedDiscardOpeningBundle,
    lastDrawnCardId: lastDrawnCard?.id ?? null,
    lastDrawnCard,
    mustOpenWithDiscardCard,
    canOpenWithSecondaryDiscard,
    stagedTotalPoints,
    stagedOpeningCheck,
    directOpeningCheck,
    extendableMeldIds,
    swappableMeldIds,
    topDiscard,
    canDrawDiscard,
    canDirectOpenWithSelection,
    canCommitStagedOpening,
    canCommitSimpleStagedWin,
    simpleStagedDiscardCard,
    directSimpleWin,
    canDiscardSelected,
    handleChangeSortMode,
    reorderHandCard,
    nudgeHandCard,
    toggleSelectCard,
    handleHumanDraw,
    handleCancelDiscardDrawForOpen,
    handleStageSelectedMeld,
    handleUnstageMeld,
    handleClearStaging,
    handleCommitMelds,
    handleSimpleWin,
    handleClickTableMeld,
    handleHumanDiscard,
    proceedFromReveal,
    handleNextRound,
    handleRestartMatch,
  };
}
