import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import { alpha, useTheme } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { useEffect, useId, useRef, useState } from 'react';
import type { RequestPhraseTranslation } from '@project/common';
import { phraseTranslationSettingsChangedEvent } from '@project/common';
import { useTranslation } from 'react-i18next';
import SafeContent from '@project/common/components/SafeContent';
import {
    distinctLemma,
    dutchNounWithArticle,
    includedSenses,
    sameSense,
    selectedSense,
} from '@project/common/living-subtitle/living-subtitle-controller';
import type { LookupResult } from '@project/common/term-dictionary';
import { senseNodes } from '@project/common/term-dictionary/render';
import type {
    LivingSubtitleDefinitionResult,
    LivingSubtitleResult,
    LivingSubtitleDefinitionAction,
    PhraseMiss,
    SenseSelection,
} from '@project/common/living-subtitle/living-subtitle-controller';

export type LivingSubtitleAction =
    | 'mine'
    | 'request-audio-access'
    | 'known'
    | 'close-word'
    | 'escape'
    | 'retry-definition'
    | LivingSubtitleDefinitionAction;

interface Props {
    readonly word: string;
    readonly manualPhrase?: boolean;
    readonly definition: LivingSubtitleDefinitionResult;
    readonly showDictionaryDetails?: boolean;
    readonly mining: LivingSubtitleResult;
    readonly needsCapturePermission?: boolean;
    /** Absent when the word cannot be marked known. */
    readonly known?: LivingSubtitleResult;
    readonly requestTranslation?: RequestPhraseTranslation;
    readonly onAction: (action: LivingSubtitleAction) => void;
}

const glass = (mode: 'light' | 'dark') => (mode === 'dark' ? 'rgba(28, 24, 38, 0.94)' : 'rgba(252, 249, 255, 0.96)');

type Found = Extract<LookupResult, { kind: 'found' }>;

/** One choosable meaning per sense, grouped by the dictionary entry it belongs to; arrow keys move the choice. */
function Meanings({
    lookup,
    selected,
    included,
    showDictionaryDetails,
    onSelect,
    onToggle,
}: {
    readonly lookup: Found;
    readonly selected: SenseSelection;
    readonly included: readonly SenseSelection[];
    readonly showDictionaryDetails: boolean;
    readonly onSelect: (selection: SenseSelection) => void;
    readonly onToggle: (selection: SenseSelection) => void;
}) {
    const { t } = useTranslation();
    const [showAll, setShowAll] = useState(false);
    const [showIncluded, setShowIncluded] = useState(false);
    const allOptions = lookup.candidates.flatMap(({ senses }, candidate) =>
        senses.map((_, sense) => ({ candidate, sense }))
    );
    const best = lookup.bestMatches ?? [];
    const compact = best.length > 1 && best.some((option) => sameSense(option, selected)) ? best : [selected];
    const isIncluded = (option: SenseSelection) => included.some((item) => sameSense(item, option));
    const visible = showIncluded ? included : showAll ? allOptions : compact;
    const current = visible.findIndex((option) => sameSense(option, selected));
    const isVisible = (option: SenseSelection) => visible.some((item) => sameSense(item, option));
    // Add/Remove and Show selected only change something when the selection differs from what is on screen.
    const selectionMatchesView = included.every(isVisible) && visible.every(isIncluded);
    const canToggle = visible.length > 1 || !selectionMatchesView;
    const listRef = useRef<HTMLDivElement>(null);
    const radios = useRef<(HTMLElement | null)[]>([]);
    const select = (index: number) => {
        onSelect(visible[index]);
        radios.current[index]?.focus();
    };
    const list = (
        <Box
            ref={listRef}
            role="radiogroup"
            tabIndex={-1}
            aria-label={t('livingSubtitle.meanings')}
            sx={{ overflowY: 'auto', overscrollBehaviorY: 'contain', touchAction: 'pan-y' }}
            onKeyDown={(e) => {
                const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
                const from = e.target instanceof HTMLElement ? radios.current.indexOf(e.target) : -1;
                if (from === -1 || (by === undefined && e.key !== ' ')) return;
                e.preventDefault();
                select(by === undefined ? from : (from + by + visible.length) % visible.length);
            }}
        >
            {visible.map((option, index) => {
                const candidate = lookup.candidates[option.candidate];
                const sense = candidate.senses[option.sense];
                const checked = index === current;
                const added = isIncluded(option);
                const newGroup = index === 0 || visible[index - 1].candidate !== option.candidate;
                const action = t(added ? 'livingSubtitle.removeMeaning' : 'livingSubtitle.addMeaning');
                return (
                    <Box key={`${option.candidate}:${option.sense}`} sx={{ mt: newGroup && index > 0 ? 1 : 0 }}>
                        {newGroup && showAll && !showIncluded && lookup.candidates.length > 1 && (
                            <Typography
                                variant="overline"
                                component="div"
                                sx={{ lineHeight: 1.6, color: 'text.secondary' }}
                            >
                                {candidate.form}
                            </Typography>
                        )}
                        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
                            <Box
                                ref={(element: HTMLElement | null) => {
                                    radios.current[index] = element;
                                }}
                                role="radio"
                                aria-checked={checked}
                                tabIndex={checked || (current === -1 && index === 0) ? 0 : -1}
                                onClick={() => onSelect(option)}
                                sx={{
                                    cursor: 'pointer',
                                    flex: 1,
                                    minWidth: 0,
                                    px: 1,
                                    py: 0.5,
                                    borderLeft: 4,
                                    borderRadius: 1,
                                    borderColor: added ? 'primary.main' : 'transparent',
                                    bgcolor: (theme) => (checked ? alpha(theme.palette.primary.main, 0.23) : undefined),
                                    '&:focus-visible': { outline: 1, outlineColor: 'primary.main' },
                                }}
                            >
                                <Typography variant="caption" component="div" color="text.secondary">
                                    <Box component="strong" sx={{ color: 'text.primary' }}>
                                        {sense.headword}
                                    </Box>
                                    {[
                                        sense.via && t('livingSubtitle.via', { form: sense.via }),
                                        showDictionaryDetails && sense.definitionTags,
                                        sense.dictionary,
                                    ]
                                        .filter(Boolean)
                                        .map((label) => ` · ${label}`)}
                                </Typography>
                                <Box
                                    sx={{
                                        fontSize: '0.95rem',
                                        lineHeight: 1.45,
                                        whiteSpace: 'pre-line',
                                        overflowWrap: 'anywhere',
                                        '& ol, & ul': { m: 0, pl: 2.5 },
                                        '& details': { fontSize: '0.85rem', color: 'text.secondary' },
                                        '& summary': { cursor: 'pointer' },
                                    }}
                                >
                                    <SafeContent nodes={senseNodes(sense, showDictionaryDetails ? 'full' : 'brief')} />
                                </Box>
                            </Box>
                            {canToggle && (
                                <Button
                                    size="small"
                                    variant={added ? 'text' : 'outlined'}
                                    aria-label={`${action} · ${sense.headword} · ${sense.dictionary}`}
                                    sx={{ borderRadius: 99, flexShrink: 0, mt: 0.25 }}
                                    onClick={(event) => {
                                        if (added && showIncluded && event.currentTarget === document.activeElement) {
                                            listRef.current?.focus({ preventScroll: true });
                                        }
                                        if (showIncluded && included.length === 1) setShowIncluded(false);
                                        onToggle(option);
                                    }}
                                >
                                    {action}
                                </Button>
                            )}
                        </Box>
                    </Box>
                );
            })}
        </Box>
    );
    return (
        <>
            {list}
            {allOptions.length > 1 && (
                <Box sx={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', flexShrink: 0 }}>
                    {!showIncluded && (
                        <Button size="small" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
                            {t(showAll ? 'livingSubtitle.bestMatches' : 'livingSubtitle.allMeanings')}
                        </Button>
                    )}
                    {(showIncluded || (included.length > 0 && !selectionMatchesView)) && (
                        <Button size="small" aria-pressed={showIncluded} onClick={() => setShowIncluded(!showIncluded)}>
                            {t(showIncluded ? 'livingSubtitle.showAllMatches' : 'livingSubtitle.showSelected')}
                        </Button>
                    )}
                </Box>
            )}
        </>
    );
}

function PhraseMeaning({
    word,
    miss,
    requestTranslation,
    onAction,
}: Pick<Props, 'word' | 'requestTranslation' | 'onAction'> & { miss: PhraseMiss }) {
    const { t } = useTranslation();
    const [available, setAvailable] = useState(false);
    const pending = useRef(false);
    useEffect(() => {
        if (!requestTranslation) return;
        let revision = 0;
        const check = () => {
            const request = ++revision;
            void requestTranslation({ kind: 'available' })
                .catch(() => false)
                .then((result) => {
                    if (request === revision) setAvailable(result === true);
                });
        };
        check();
        window.addEventListener(phraseTranslationSettingsChangedEvent, check);
        return () => {
            ++revision;
            window.removeEventListener(phraseTranslationSettingsChangedEvent, check);
        };
    }, [requestTranslation]);
    const translate = async () => {
        if (!requestTranslation || !available || pending.current) return;
        pending.current = true;
        const { selectionId, context } = miss;
        onAction({ type: 'phrase-translation', selectionId, result: { status: 'pending' } });
        const translation = await requestTranslation({ kind: 'translate', text: word, context }).catch(() => undefined);
        onAction({
            type: 'phrase-translation',
            selectionId,
            result:
                typeof translation === 'string' && translation.trim()
                    ? { status: 'success', text: translation }
                    : { status: 'error' },
        });
        pending.current = false;
    };
    return (
        <>
            <Typography sx={{ fontSize: '0.95rem', lineHeight: 1.45 }}>
                {miss.translation.status === 'success' ? miss.translation.text : t('livingSubtitle.noResult')}
            </Typography>
            {miss.translation.status === 'error' && (
                <Typography variant="body2" color="error">
                    {t('livingSubtitle.translationFailed')}
                </Typography>
            )}
            {available && requestTranslation && miss.translation.status !== 'success' && (
                <Button size="small" disabled={miss.translation.status === 'pending'} onClick={translate}>
                    {t('livingSubtitle.translateInContext')}
                </Button>
            )}
        </>
    );
}

/** The word card: a clicked word's meanings to choose from, Known and Mine, with the word as the card's target. */
export default function LivingSubtitleCard({
    word,
    manualPhrase,
    definition,
    mining,
    needsCapturePermission,
    known,
    requestTranslation,
    showDictionaryDetails = false,
    onAction,
}: Props) {
    const mineWarningId = useId();
    const { t } = useTranslation();
    const theme = useTheme();
    const sense = selectedSense(definition)?.sense;
    const noun = dutchNounWithArticle(sense);
    const lemma = distinctLemma(word, sense?.headword);
    const showSelectedWord = Boolean(lemma || (manualPhrase && noun && word !== noun.article + noun.afterArticle));
    const found =
        definition.status === 'success' && definition.lookup.kind === 'found'
            ? {
                  lookup: definition.lookup,
                  selected: definition.selected,
                  included: includedSenses(definition),
              }
            : undefined;
    return (
        <Box
            role="dialog"
            aria-label={word}
            sx={{
                bgcolor: glass(theme.palette.mode),
                color: 'text.primary',
                border: 1,
                borderColor: alpha(theme.palette.text.primary, 0.16),
                boxShadow: '0 2px 8px rgba(0, 0, 0, 0.3)', // must fit inside the frame's padding: its edge clips it
                borderRadius: 3,
                px: 2.25,
                pt: 1.75,
                pb: 1.5,
                width: 300,
                maxWidth: '100%',
                maxHeight: 360,
                display: 'flex',
                flexDirection: 'column',
                overflowY: 'auto',
                textAlign: 'left',
            }}
        >
            <Box sx={{ display: 'flex', flexShrink: 0, alignItems: 'flex-start', gap: 1 }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography
                        component="strong"
                        sx={{
                            display: 'block',
                            fontSize: '1.3rem',
                            fontWeight: 700,
                            lineHeight: 1.2,
                            overflowWrap: 'anywhere',
                        }}
                    >
                        {showSelectedWord && `${word} → `}
                        <Box
                            component="span"
                            sx={showSelectedWord ? { fontWeight: 400, color: 'text.secondary' } : undefined}
                        >
                            {noun && (
                                <Chip
                                    component="span"
                                    label={noun.article}
                                    size="small"
                                    sx={{ verticalAlign: 'middle' }}
                                />
                            )}
                            {noun?.afterArticle ?? lemma ?? word}
                        </Box>
                    </Typography>
                    {sense?.dictionary && (
                        <Typography
                            component="div"
                            variant="caption"
                            color="text.secondary"
                            noWrap
                            title={sense.dictionary}
                        >
                            {sense.dictionary}
                        </Typography>
                    )}
                </Box>
                <IconButton
                    size="small"
                    aria-label={t('livingSubtitle.closeWord')}
                    onClick={() => onAction('close-word')}
                    sx={{ mt: -0.5, mr: -1, color: 'text.secondary' }}
                >
                    ×
                </IconButton>
            </Box>
            <Box
                sx={{
                    mt: 1.25,
                    mb: 1.5,
                    minHeight: 24,
                    ...(found
                        ? { display: 'flex', flexDirection: 'column' }
                        : { pl: 1.25, borderLeft: 2, borderColor: 'primary.main', overflowY: 'auto' }),
                }}
            >
                {definition.status === 'pending' && (
                    <Typography variant="body2" color="text.secondary">
                        <CircularProgress size={12} sx={{ mr: 1 }} />
                        {t('livingSubtitle.loading')}
                    </Typography>
                )}
                {found && (
                    <Meanings
                        lookup={found.lookup}
                        selected={found.selected}
                        included={found.included}
                        showDictionaryDetails={showDictionaryDetails}
                        onSelect={(selection) => onAction({ type: 'select-sense', ...selection })}
                        onToggle={(selection) => onAction({ type: 'toggle-sense', ...selection })}
                    />
                )}
                {definition.status === 'success' && !found && (
                    <Typography sx={{ fontSize: '0.95rem', lineHeight: 1.45 }}>
                        {t('livingSubtitle.noResult')}
                    </Typography>
                )}
                {definition.status === 'phrase-miss' && (
                    <PhraseMeaning
                        key={definition.selectionId}
                        word={word}
                        miss={definition}
                        requestTranslation={requestTranslation}
                        onAction={onAction}
                    />
                )}
                {definition.status === 'error' && (
                    <Typography variant="body2" color="error">
                        {t(`livingSubtitle.error.${definition.message}`, { defaultValue: definition.message })}{' '}
                        <Button size="small" onClick={() => onAction('retry-definition')}>
                            {t('livingSubtitle.retry')}
                        </Button>
                    </Typography>
                )}
            </Box>
            <Box sx={{ display: 'flex', flexShrink: 0, justifyContent: 'center', flexWrap: 'wrap', gap: 1 }}>
                {known && (
                    <Button
                        variant="outlined"
                        size="small"
                        sx={{ borderRadius: 99, px: 2 }}
                        // wait for the meaning: its forms are what the save stores
                        disabled={
                            known.status === 'pending' || known.status === 'success' || definition.status === 'pending'
                        }
                        onClick={() => onAction('known')}
                    >
                        {t(
                            known.status === 'pending'
                                ? 'livingSubtitle.markingKnown'
                                : known.status === 'success'
                                  ? 'livingSubtitle.markedKnown'
                                  : 'livingSubtitle.known'
                        )}
                    </Button>
                )}
                <Button
                    variant="contained"
                    size="small"
                    color={needsCapturePermission ? 'warning' : 'primary'}
                    aria-describedby={needsCapturePermission ? mineWarningId : undefined}
                    sx={{ borderRadius: 99, px: 2 }}
                    // wait for the meaning, so the card is not mined without its definition
                    disabled={
                        needsCapturePermission ||
                        mining.status === 'pending' ||
                        definition.status === 'pending' ||
                        (definition.status === 'phrase-miss' && definition.translation.status === 'pending') ||
                        found?.included.length === 0
                    }
                    onClick={() => onAction('mine')}
                >
                    {t(
                        mining.status === 'pending'
                            ? 'livingSubtitle.mining'
                            : mining.status === 'success'
                              ? 'livingSubtitle.mined'
                              : (found?.included.length ?? 0) > 1
                                ? 'livingSubtitle.mineMeanings'
                                : 'livingSubtitle.mine',
                        { count: found?.included.length }
                    )}
                </Button>
            </Box>
            {needsCapturePermission && (
                <Button
                    id={mineWarningId}
                    color="warning"
                    size="small"
                    sx={{ alignSelf: 'center', px: 1, py: 0, typography: 'caption', textDecoration: 'underline' }}
                    onClick={() => onAction('request-audio-access')}
                >
                    {t('activeTabPermissionRequest.title')}
                </Button>
            )}
            <Box role="status" aria-live="polite" sx={{ flexShrink: 0 }}>
                {known?.status === 'error' && (
                    <Typography variant="body2" color="error" sx={{ mt: 1 }}>
                        {t('livingSubtitle.error.known')}{' '}
                        <Button size="small" onClick={() => onAction('known')}>
                            {t('livingSubtitle.retry')}
                        </Button>
                    </Typography>
                )}
                {mining.status === 'error' && (
                    <Typography variant="body2" color="error" sx={{ mt: 1 }}>
                        {t('livingSubtitle.error.mining', { message: mining.message })}
                    </Typography>
                )}
            </Box>
        </Box>
    );
}
