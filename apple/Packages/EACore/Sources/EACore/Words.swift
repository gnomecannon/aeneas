import Foundation

/// Word of the day (CONTRACT.md section 2, `word`, and section 3, Word of the day; module `words`): one vocabulary word
/// a day, picked by the hub's local model from the kinds of words the owner chose. The hub writes each word as a `word`
/// item, which syncs; the apps show it on Today and in the widgets and never edit it. The model runs only when the owner
/// asks for something: Today never asks for a word when it shows, only when Choose today's word is tapped.
public struct WordOfDay: Codable, Equatable, Sendable {
    /// The hub's local day it is the word for, `YYYY-MM-DD`.
    public var date: String
    public var word: String
    public var partOfSpeech: String?
    /// A plain respelling, the stressed syllable in capitals ("PET-ri-kor").
    public var pronunciation: String?
    public var definition: String
    public var example: String?
    public var origin: String?
    /// The kind of word it was picked for.
    public var category: String?

    public init(date: String, word: String, partOfSpeech: String? = nil, pronunciation: String? = nil, definition: String,
                example: String? = nil, origin: String? = nil, category: String? = nil) {
        self.date = date; self.word = word; self.partOfSpeech = partOfSpeech; self.pronunciation = pronunciation
        self.definition = definition; self.example = example; self.origin = origin; self.category = category
    }

    /// The word an item holds, or nil when it is not a word or lacks the word or its meaning.
    public init?(_ e: Entity) {
        func text(_ key: String) -> String? {
            let s = StyleGuard.dashes(e.str(key)).trimmingCharacters(in: .whitespacesAndNewlines)
            return s.isEmpty ? nil : s
        }
        guard e.kind == .word, !e.isDeleted, let word = text("word"), let definition = text("definition") else { return nil }
        self.init(date: e.str("date"), word: word, partOfSpeech: text("part_of_speech"), pronunciation: text("pronunciation"),
                  definition: definition, example: text("example"), origin: text("origin"), category: text("category"))
    }

    /// The part of speech and the respelling on one line ("noun · PET-ri-kor"), or nil when it has neither.
    public var detail: String? {
        let parts = [partOfSpeech, pronunciation].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// The same word without the example and origin: what the widgets keep.
    public var short: WordOfDay {
        WordOfDay(date: date, word: word, partOfSpeech: partOfSpeech, pronunciation: pronunciation, definition: definition)
    }
}

public enum Words {
    /// The kinds of words when none were chosen: the hub's `DEFAULT_WORD_KINDS`.
    public static let defaultKinds = "any good vocabulary word"

    /// The kinds of words, one per entry: split at commas, semicolons and line breaks, spaces tidied, each named once
    /// (case ignored); none is the default. The hub's `wordKindsList`.
    public static func kindsList(_ text: String) -> [String] {
        var seen: Set<String> = []
        var out: [String] = []
        for part in text.split(whereSeparator: { $0 == "," || $0 == ";" || $0 == "\n" }) {
            let k = part.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            guard !k.isEmpty, seen.insert(k.lowercased()).inserted else { continue }
            out.append(k)
        }
        return out.isEmpty ? [defaultKinds] : out
    }

    /// Today's word: the newest `word` item for `day` whose kind is one of the owner's kinds of words now (case
    /// ignored), as `GET /words/today` picks it. With the kinds not known yet (never read from the hub), the newest word
    /// for the day of any kind.
    public static func today(_ words: [Entity], kinds: String?, day: String) -> Entity? {
        let wanted = kinds.map { Set(kindsList($0).map { $0.lowercased() }) }
        return words
            .filter { !$0.isDeleted && $0.str("date") == day && WordOfDay($0) != nil }
            .filter { w in wanted.map { $0.contains(w.str("category").lowercased()) } ?? true }
            .max { a, b in a.created_at != b.created_at ? a.created_at < b.created_at : a.id < b.id }
    }

    /// What the card, the widgets and Settings say.
    public enum Texts {
        public static let title = "Word of the day"
        public static let kinds = "Kinds of words"
        public static let hint = "Separate kinds with commas, for example: legal terms, music theory, words from Latin. Each day takes the next kind in turn."
        public static let save = "Save"
        public static let saved = "Saved. Today's word comes from these kinds the next time one is chosen."
        public static let choose = "Choose today's word"
        public static let choosing = "Choosing today's word..."
        /// The card with no word for the day yet, above its button.
        public static let noneYet = "No word yet today."
        /// A widget with no word for the day: it never asks for one.
        public static let widgetNone = "No word yet today. Open Today to choose one."
        /// A widget while the module is off.
        public static let off = "Turn on Word of the day in Settings, Modules."
    }
}
