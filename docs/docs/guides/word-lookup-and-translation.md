---
sidebar_position: 12
---

# Word lookup and sentence translation

## Word lookup on the video

On desktop, click a word in the first subtitle track. Playback pauses, the word is highlighted, and a card opens above the line with its dictionary meaning from the word lookup provider configured for that track (no model tokens).

This also works for local video in the web app's own player, with or without the extension. The web app uses the chosen provider and mines the card the same way as its other mining shortcuts.

**Mine** mines exactly this sentence, without joining neighboring lines, using your usual audio padding and click-to-mine action. By default, the clicked word goes to the Anki card's word field, and the included meanings go to the definition field. The definition gets only the meanings, without examples, grammar, etymology or source links, and starts with the dictionary form when you clicked an inflected word, such as _gaan_ for _ging_.

To look up a phrase, drag across words in one subtitle, or click one end of the phrase and Shift-click the other. Both gestures work in either direction. The card includes each end word in full. You can still copy the text you dragged across.

**Mine** saves the selected phrase in **Word** and the original subtitle in **Sentence**, even with Dutch article export enabled. If the dictionary has no entry for the whole phrase, you can mine it with an empty **Definition**.

With DeepL enabled for this player, a phrase with no dictionary entry also offers **Translate in context**. Click it to translate the phrase into English using the subtitle as context. Mining then saves that translation in **Definition**. On streaming sites, this requires a DeepL key in the Chrome extension. On the hosted web app, it also requires a personal build and the web translation permission described below.

The dictionary links an inflected form to its base form, so the card shows the base form's meaning: _hadden_ shows the meaning of _hebben_ (to have).

Close the card with **×** or Escape. Resuming or seeking closes it too.

For built-in word lookup, open **Word lookup** in settings, choose **Built-in**, and set the subtitle language. Import one or more Yomitan dictionary ZIPs in the same section. If you select several ZIPs, the app imports them one at a time.

When a Dutch sentence continues in the next subtitle, you can click either half of a separable verb. For example, if _Ze belt haar broer_ is followed by _op._, clicking _belt_ or _op_ opens _opbellen_ in the built-in dictionary. The highlight stays on the word you clicked. **Mine** saves that word and its original subtitle.

For Dutch, the word card shows the article when the dictionary gives the selected noun's gender. Click _huizen_ to see _het huis_ beside it, even with dictionary details off. Choosing a different meaning can change the article, as in _de portier_ (doorman) and _het portier_ (car door). Enable **Use Dutch articles in the Anki Word field** under **Word lookup** to save _het huis_ in the Word field. The Sentence field keeps _huizen_. Words without a verified article keep their clicked spelling.

The card starts with one suggested meaning. It uses matching phrases and words shared by the subtitle and the dictionary's definitions or examples. For Dutch, it also checks nearby dialogue on the same track. In _Hij neemt op_, a ringing phone favors “answer the phone” and a microphone sound check favors “record,” when the dictionary offers those meanings. If the dialogue is ambiguous, the card keeps its usual suggestion. Choose **All meanings** to select another definition before mining.

To show examples, grammar labels and etymology from supported dictionaries, enable **Show examples, grammar and etymology in word cards** under **Word lookup**.

Use **Add** or **Remove** to pick meanings for an Anki card, and **Show selected** to review them before mining. Mining several meanings labels each one with its dictionary. The card highlights the selected meaning and shows its dictionary below the word. The word, **Known**, and **Mine** stay visible while you scroll through the meanings.

When using Yomitan as the provider, word meanings need a [Yomitan URL](annotation.md) on subtitle track 1 and a Dutch dictionary in Yomitan, such as a Dutch Wiktionary dictionary from [wiktionary-to-yomitan](https://yomidevs.github.io/wiktionary-to-yomitan/download/). Yomitan has no Dutch deinflection, so an inflected form is found only when the dictionary lists it. Without Yomitan, the card shows an error with **Retry**, and **Mine** keeps working.

## Translate sentences in the Anki dialog {#sentence-translation}

In Chrome, the Anki dialog uses [DeepL](https://www.deepl.com/pro-api) to fill **Sentence Translation** once when you open it. Sentences are translated into American English, and DeepL detects the source language. Editing **Sentence** does not send another request while the dialog is open. Re-recording or retaking the screenshot keeps the translation already in the field, even if you edited **Sentence**. If the first lookup had not finished, the reopened dialog tries again.

1. Sign up for a DeepL API plan (Free or Pro) and copy the authentication key from your DeepL account. Free keys end in `:fx`; either kind works.
2. In the extension's **Anki** settings, paste the key into **DeepL API key** and click **Save**. The key is stored only in this browser's extension storage and is sent only to DeepL.
3. Add a custom asbplayer field named exactly `Sentence Translation` and map it to the corresponding field in your Anki note type. The translation box appears once the mapping is set.
4. Mine a subtitle and open the Anki dialog. Review the translation and edit it before exporting.

On the hosted web app, you can enter a mapped translation manually. Personal builds made with `ZINVANGER_PERSONAL_HOSTED_TRANSLATION=1` also show **Allow the Zinvanger web app to translate sentences with this API key** below the key. With it on, the hosted web app's Anki dialog fills **Sentence Translation** through the extension too.

On streaming sites, the translating dialog runs in the extension's own frame, where page-injected dictionary popups are unavailable. Clear the API key in **Anki** settings to use the dialog with those popups again.
