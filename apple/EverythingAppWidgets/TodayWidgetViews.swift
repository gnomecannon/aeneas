import SwiftUI
import WidgetKit
import EACore

// The views of the Today, Word of the day, Capture and Ask widgets (CONTRACT.md, Home and Lock Screen widgets). They
// are built into the app as well, where a Debug build draws them in a gallery for screenshots (WidgetGallery); there
// a task's check is a plain circle, since only the widget can run its intent.

/// The links the widgets open.
enum WidgetLinks {
    static let today = URL(string: "everythingapp://today")!
    static let capture = URL(string: "everythingapp://capture")!
    static let ask = URL(string: "everythingapp://ask")!
    /// Settings, Widgets: where weather is turned on and Apple Weather's sources are.
    static let widgets = URL(string: "everythingapp://widgets")!
    static let captureSymbol = "square.and.pencil"
    static let askSymbol = "bubble.left.and.text.bubble.right"
}

extension View {
    /// Titles are the person's own words: redacted while the device is locked (lock screen, StandBy) unless they turned
    /// on Settings, Privacy on this device, Show titles on the lock screen.
    func lockScreenPrivate() -> some View { privacySensitive(!SharedConfig.shared.lockScreenTitles) }
}

/// One moment of the Today widget: the Next line at `date`, the day's snapshot, this widget's choices and the weather.
struct TodayEntry: TimelineEntry {
    var date: Date
    var line: TodayBoard.LineWords
    var snapshot: TodayWidgetSnapshot
    /// Captures still to sort.
    var unprocessed: Int
    var options: TodayWidgetOptions = .standard
    var weather: WidgetWeather? = nil
    /// Why there is no weather, when it is on and there is none.
    var weatherNote: WidgetWeatherNote? = nil
}

/// One moment of the Word of the day widget.
struct WordEntry: TimelineEntry {
    var date: Date
    var wordsOn: Bool
    var word: WordOfDay?
}

// MARK: Today

extension TechTone {
    /// A shape for each light, so it reads in a tinted or Lock Screen widget where every color is the same.
    var widgetSymbol: String {
        switch self {
        case .ok: return "checkmark.circle.fill"
        case .warn: return "exclamationmark.triangle.fill"
        case .danger: return "exclamationmark.octagon.fill"
        case .muted: return "minus.circle.fill"
        }
    }

    var widgetColor: Color {
        switch self {
        case .ok: return .green
        case .warn: return .orange
        case .danger: return .red
        case .muted: return .gray
        }
    }
}

/// The Today widget (CONTRACT.md, Home and Lock Screen widgets): the date large with the weather beside it, the Next
/// line, then this widget's parts in Today's order (Tech, today's events, To do with a round check for each task, Word
/// of the day), and Capture and Ask. As many rows as fit: fewer events, tasks and Tech lines before a part is left out.
/// A part set to Only when unlocked shows a count with nothing named while the device is locked (the system draws the
/// widget with the privacy redaction then: a locked Lock Screen, StandBy, Today View).
struct TodayWidgetView: View {
    var entry: TodayEntry
    var family: WidgetFamily
    /// The round check before a task: the widget's Done intent, or a plain circle in the app's gallery.
    var check: (TodayWidgetSnapshot.Task) -> AnyView
    @Environment(\.redactionReasons) private var redaction

    private var locked: Bool { redaction.contains(.privacy) }
    private var o: TodayWidgetOptions { entry.options }
    private var events: [TodayWidgetSnapshot.Event] { entry.snapshot.events(at: entry.date) }
    private var tasks: [TodayWidgetSnapshot.Task] { entry.snapshot.tasks(at: entry.date) }
    private var word: WordOfDay? { entry.snapshot.word(at: entry.date) }
    private var cards: [TodayWidgetOptions.Card] { o.cards(entry.snapshot, at: entry.date) }
    /// The weather to draw now: none while it is off, or only for an unlocked device and the device is locked.
    private var weather: WidgetWeather? { o.weather.detailed(locked: locked) ? entry.weather?.at(entry.date) : nil }

    var body: some View {
        switch family {
        case .systemSmall: small
        case .systemMedium: medium
        case .systemExtraLarge: extraLarge
        #if os(iOS)
        case .accessoryRectangular: rectangular
        case .accessoryInline: inline
        #endif
        default: large
        }
    }

    // MARK: sizes

    /// How many rows each part may take, from the most to the fewest.
    private struct Rows { var events: Int; var tasks: Int; var tech: Int; var word: Int }

    /// The parts with the most rows that fit, then with fewer, then fewer parts, the last first. Each try is written
    /// out: ViewThatFits stopped on a precondition with tries made by a ForEach.
    private func fitted(_ shown: [TodayWidgetOptions.Card], _ rows: [Rows]) -> some View {
        let fewest = rows.last ?? Rows(events: 1, tasks: 1, tech: 0, word: 1)
        let r = { (i: Int) -> Rows in rows.isEmpty ? fewest : rows[min(i, rows.count - 1)] }
        let first = { (dropped: Int) -> [TodayWidgetOptions.Card] in Array(shown.prefix(max(0, shown.count - dropped))) }
        return ViewThatFits(in: .vertical) {
            Group {
                parts(shown, r(0)); parts(shown, r(1)); parts(shown, r(2)); parts(shown, r(3))
                parts(shown, r(4)); parts(shown, r(5)); parts(shown, r(6)); parts(shown, r(7))
            }
            Group {
                parts(first(1), fewest); parts(first(2), fewest); parts(first(3), fewest); parts(first(4), fewest)
            }
        }
    }

    private var large: some View {
        VStack(alignment: .leading, spacing: 8) {
            header(big: true)
            nextLine(lines: 2)
            fitted(cards, [Rows(events: 4, tasks: 5, tech: 3, word: 2), Rows(events: 4, tasks: 4, tech: 2, word: 2),
                           Rows(events: 3, tasks: 4, tech: 2, word: 1), Rows(events: 3, tasks: 3, tech: 1, word: 1),
                           Rows(events: 2, tasks: 3, tech: 1, word: 1), Rows(events: 2, tasks: 2, tech: 1, word: 1),
                           Rows(events: 1, tasks: 2, tech: 1, word: 1), Rows(events: 1, tasks: 1, tech: 0, word: 1)])
            Spacer(minLength: 0)
            if o.buttons { buttons }
        }
    }

    /// Two columns: the date, the Next line and the first half of the parts on the left, the rest and Capture and Ask
    /// on the right.
    private var extraLarge: some View {
        let half = (cards.count + 1) / 2
        let rows = [Rows(events: 5, tasks: 6, tech: 4, word: 2), Rows(events: 4, tasks: 5, tech: 3, word: 2),
                    Rows(events: 3, tasks: 4, tech: 2, word: 2), Rows(events: 2, tasks: 3, tech: 1, word: 2),
                    Rows(events: 1, tasks: 2, tech: 1, word: 1)]
        return HStack(alignment: .top, spacing: 20) {
            VStack(alignment: .leading, spacing: 8) {
                header(big: true)
                nextLine(lines: 2)
                fitted(Array(cards.prefix(half)), rows)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .topLeading)
            VStack(alignment: .leading, spacing: 8) {
                fitted(Array(cards.dropFirst(half)), rows)
                Spacer(minLength: 0)
                if o.buttons { buttons }
            }
            .frame(maxWidth: .infinity, alignment: .topLeading)
        }
    }

    private var medium: some View {
        VStack(alignment: .leading, spacing: 6) {
            header(big: false)
            nextLine(lines: 1)
            fitted(cards, [Rows(events: 2, tasks: 2, tech: 1, word: 1), Rows(events: 1, tasks: 1, tech: 1, word: 1),
                           Rows(events: 1, tasks: 1, tech: 0, word: 1)])
            Spacer(minLength: 0)
        }
    }

    /// The day large, the weather beside it, and the Next line, else Tech's light.
    private var small: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .top, spacing: 4) {
                VStack(alignment: .leading, spacing: -2) {
                    Text(entry.date, format: .dateTime.weekday(.wide))
                        .font(.caption.weight(.bold)).textCase(.uppercase).foregroundStyle(.red)
                        .widgetAccentable()
                    Text(entry.date, format: .dateTime.day())
                        .font(.system(size: 42, weight: .bold, design: .rounded))
                }
                Spacer(minLength: 0)
                if let w = weather {
                    VStack(alignment: .trailing, spacing: 0) {
                        weatherSymbol(w).font(.title3)
                        Text(w.temperature()).font(.title3.weight(.semibold)).monospacedDigit()
                    }
                    .privacySensitive(o.weather == .unlocked)
                }
            }
            .lineLimit(1)
            Text(entry.date, format: .dateTime.month(.wide)).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            Spacer(minLength: 0)
            if o.next != .off {
                nextWords(lines: 3).font(.footnote)
            } else if o.tech != .off, let t = entry.snapshot.tech {
                techLight(t, detailed: o.tech.detailed(locked: locked))
            }
        }
    }

    #if os(iOS)
    /// The Lock Screen's rectangle: the first three lines of the weather, the Next line and the parts in Today's
    /// order, each one line.
    private var rectangular: some View {
        let lines = lockLines.prefix(3)
        return VStack(alignment: .leading, spacing: 1) {
            ForEach(Array(lines.enumerated()), id: \.offset) { i, line in
                line.font(i == 0 ? .headline : .footnote).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The line beside the date above the Lock Screen's clock: the weather, else Tech's light, else the Next line.
    @ViewBuilder private var inline: some View {
        if let w = weather {
            Label { Text("\(w.temperature()) \(w.condition)") } icon: { Image(systemName: w.symbol) }
        } else if o.tech != .off, let t = entry.snapshot.tech {
            Label { Text(o.tech.detailed(locked: locked) ? "Tech: \(t.label)" : t.lockedWords) } icon: { Image(systemName: t.tone.widgetSymbol) }
        } else if o.next != .off {
            Text(o.next.detailed(locked: locked) ? entry.line.text : entry.line.lockedText).privacySensitive(o.next == .unlocked)
        } else {
            Text(entry.date, format: .dateTime.weekday(.wide).month(.wide).day())
        }
    }

    /// The Lock Screen's lines, in order: the weather, the Next line, then the parts.
    private var lockLines: [AnyView] {
        var out: [AnyView] = []
        if let w = weather {
            out.append(AnyView(HStack(spacing: 4) {
                Image(systemName: w.symbol)
                Text([w.temperature(), w.highLow()].filter { !$0.isEmpty }.joined(separator: "  "))
            }))
        }
        if o.next != .off { out.append(AnyView(nextWords(lines: 1))) }
        for card in cards {
            switch card {
            case .tech:
                // The short words: the light's own words were cut off on the Lock Screen, and they name nothing either.
                if let t = entry.snapshot.tech { out.append(AnyView(techLight(t, detailed: false))) }
            case .events:
                if o.events.detailed(locked: locked), let e = events.first {
                    out.append(AnyView((Text(time(e) + " ") + Text(StyleGuard.dashes(e.title))).privacySensitive(o.events == .unlocked)))
                } else {
                    out.append(AnyView(Text(entry.snapshot.lockedEvents(at: entry.date))))
                }
            case .todo:
                out.append(AnyView(Text(entry.snapshot.lockedTasks(at: entry.date))))
            case .word:
                if let word { out.append(AnyView(Text("\(word.word): \(word.definition)"))) }
            }
        }
        return out
    }
    #endif

    // MARK: the date and the weather

    /// The weekday and the date large on the left; the weather on the right.
    private func header(big: Bool) -> some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 0) {
                Text(entry.date, format: .dateTime.weekday(.wide))
                    .font(big ? .largeTitle.weight(.bold) : .title.weight(.bold))
                    .widgetAccentable()
                Text(entry.date, format: .dateTime.month(.wide).day())
                    .font(big ? .title3.weight(.semibold) : .subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 4)
            weatherBlock(big: big)
        }
    }

    @ViewBuilder private func weatherBlock(big: Bool) -> some View {
        if let w = weather {
            VStack(alignment: .trailing, spacing: 1) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    weatherSymbol(w).font(big ? .title2 : .title3)
                    Text(w.temperature()).font(big ? .largeTitle.weight(.semibold) : .title.weight(.semibold)).monospacedDigit()
                }
                Text([w.condition, w.rainWords ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")).font(.caption.weight(.medium))
                // Apple Weather's mark, as its terms ask wherever its data is shown; its sources are linked from
                // Settings, Widgets.
                (Text(w.highLow()).foregroundStyle(.secondary) + Text(big ? "   \u{F8FF} Weather" : "").foregroundStyle(.tertiary))
                    .font(.caption)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .privacySensitive(o.weather == .unlocked)
            .accessibilityElement(children: .combine)
        } else if o.weather.detailed(locked: locked), let note = entry.weatherNote {
            Link(destination: WidgetLinks.widgets) {
                Text(note.words).font(.caption).foregroundStyle(Color.secondary).multilineTextAlignment(.trailing)
                    .frame(maxWidth: 120, alignment: .trailing)
            }
        }
    }

    private func weatherSymbol(_ w: WidgetWeather) -> some View {
        Image(systemName: w.symbol).symbolRenderingMode(.multicolor).accessibilityHidden(true)
    }

    // MARK: the Next line

    @ViewBuilder private func nextLine(lines: Int) -> some View {
        // "Nothing else today" is said once, under Today, when no event is left.
        let w = entry.line
        if o.next != .off && !(w.label == .today && w.title == TodayBoard.nothingElse && cards.contains(.events)) {
            nextWords(lines: lines).font(.subheadline)
        }
    }

    /// The Next line in Today's words, or with nothing named while the device is locked and it is set so.
    @ViewBuilder private func nextWords(lines: Int) -> some View {
        let w = entry.line
        if o.next.detailed(locked: locked) {
            (Text(w.lead) + Text(StyleGuard.dashes(w.title)).fontWeight(w.label == .today ? .regular : .semibold)
                + Text(w.when.isEmpty ? "" : " " + w.when) + Text(w.aside.isEmpty ? "" : ", " + w.aside).foregroundStyle(.secondary))
                .lineLimit(lines)
                .privacySensitive(o.next == .unlocked)
        } else {
            Text(w.lockedText).lineLimit(lines)
        }
    }

    // MARK: parts

    private func parts(_ shown: [TodayWidgetOptions.Card], _ rows: Rows) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(shown, id: \.self) { card in
                switch card {
                case .tech: techPart(rows.tech)
                case .events: eventList(rows.events)
                case .todo: todo(rows.tasks)
                case .word: if rows.word > 0 { wordPart(lines: rows.word) }
                }
            }
        }
    }

    private func time(_ e: TodayWidgetSnapshot.Event) -> String {
        e.allDay ? "All day" : (e.start.map { $0.formatted(date: .omitted, time: .shortened) } ?? "")
    }

    /// Tech's light ("All good", "2 things need a look"), then what needs a look, else each machine with its light: up
    /// to `lines` rows under the light. Locked, and set to Only when unlocked: the light alone, nothing named.
    @ViewBuilder private func techPart(_ lines: Int) -> some View {
        if let t = entry.snapshot.tech {
            let detailed = o.tech.detailed(locked: locked)
            VStack(alignment: .leading, spacing: 4) {
                techLight(t, detailed: detailed)
                if detailed && lines > 0 {
                    if !t.looks.isEmpty {
                        let shown = Array(t.looks.prefix(lines))
                        ForEach(shown) { look in
                            HStack(spacing: 6) {
                                Image(systemName: look.tone.widgetSymbol).font(.caption2).foregroundStyle(look.tone.widgetColor)
                                    .accessibilityHidden(true)
                                Text(look.text).font(.footnote).lineLimit(1)
                            }
                        }
                        if t.looks.count > shown.count {
                            Text("\(t.looks.count - shown.count) more in Tech").font(.caption).foregroundStyle(.secondary)
                        }
                    } else if !t.machines.isEmpty {
                        machinesLine(t.machines)
                    }
                }
            }
            .privacySensitive(o.tech == .unlocked && detailed && lines > 0)
        }
    }

    /// The light in one line: its mark in its color, "Tech", and what it says.
    private func techLight(_ t: TechBrief, detailed: Bool) -> some View {
        HStack(spacing: 5) {
            Image(systemName: t.tone.widgetSymbol).foregroundStyle(t.tone.widgetColor).accessibilityHidden(true)
            if detailed {
                (Text("Tech  ").fontWeight(.semibold) + Text(t.label).foregroundStyle(t.tone == .ok ? Color.secondary : t.tone.widgetColor))
            } else {
                Text(t.lockedWords)
            }
        }
        .font(.footnote)
        .lineLimit(1)
        .accessibilityElement(children: .combine)
    }

    /// Each machine on one line with its light, as many as fit and how many more.
    private func machinesLine(_ machines: [TechBrief.Line]) -> some View {
        func row(_ n: Int) -> some View {
            let n = max(1, min(n, machines.count))
            return HStack(spacing: 10) {
                ForEach(machines.prefix(n)) { m in
                    HStack(spacing: 3) {
                        Image(systemName: m.tone.widgetSymbol).font(.system(size: 9)).foregroundStyle(m.tone.widgetColor)
                        Text(m.text).font(.caption)
                    }
                    .accessibilityElement(children: .combine)
                }
                if n < machines.count { Text("+\(machines.count - n)").font(.caption).foregroundStyle(.secondary) }
            }
            .fixedSize()
        }
        return ViewThatFits(in: .horizontal) {
            row(machines.count); row(8); row(7); row(6); row(5); row(4); row(3); row(2); row(1)
        }
    }

    /// The rest of today's events, the next first: time and title. Locked, and set to Only when unlocked: how many.
    private func eventList(_ limit: Int) -> some View {
        let shown = Array(events.prefix(limit))
        let detailed = o.events.detailed(locked: locked)
        // No heading: the times say they are today's events, and a heading cost a row.
        return VStack(alignment: .leading, spacing: 3) {
            if !detailed || shown.isEmpty {
                Text(detailed ? TodayBoard.nothingElse : entry.snapshot.lockedEvents(at: entry.date)).font(.footnote).foregroundStyle(.secondary)
            } else {
                ForEach(shown) { e in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(time(e)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                            .frame(width: 62, alignment: .leading)
                        Text(StyleGuard.dashes(e.title)).font(.footnote).lineLimit(1)
                    }
                    .privacySensitive(o.events == .unlocked)
                }
            }
        }
    }

    /// To do: each task with a round check that marks it done. Locked, and set to Only when unlocked: how many.
    private func todo(_ limit: Int) -> some View {
        let shown = Array(tasks.prefix(limit))
        let detailed = o.todo.detailed(locked: locked)
        // No heading: the round checks say they are tasks.
        return VStack(alignment: .leading, spacing: 3) {
            if !detailed || shown.isEmpty {
                Text(entry.snapshot.lockedTasks(at: entry.date)).font(.footnote).foregroundStyle(.secondary)
            } else {
                ForEach(shown) { t in
                    HStack(spacing: 8) {
                        check(t)
                        Text(StyleGuard.dashes(t.title)).font(.footnote).lineLimit(1).privacySensitive(o.todo == .unlocked)
                    }
                }
            }
        }
    }

    /// Word of the day: a book, the word and its meaning, on one or two lines. Locked, and set to Only when unlocked:
    /// left out.
    @ViewBuilder private func wordPart(lines: Int) -> some View {
        if let word, o.word.detailed(locked: locked) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "character.book.closed").font(.caption).foregroundStyle(.secondary).accessibilityHidden(true)
                (Text(word.word).fontWeight(.semibold) + Text("  " + word.definition).foregroundStyle(.secondary))
                    .font(.footnote).lineLimit(lines)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(Words.Texts.title): \(word.word), \(word.definition)")
        }
    }

    /// Capture (with the count to sort, when any) and Ask, opening the app on each.
    private var buttons: some View {
        HStack(spacing: 8) {
            Link(destination: WidgetLinks.capture) {
                pill(entry.unprocessed > 0 ? "Capture, \(entry.unprocessed) to sort" : "Capture", symbol: WidgetLinks.captureSymbol)
            }
            Link(destination: WidgetLinks.ask) { pill("Ask", symbol: WidgetLinks.askSymbol) }
        }
    }

    private func pill(_ words: String, symbol: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: symbol).font(.footnote.weight(.semibold)).foregroundStyle(.tint)
            // Color.primary, not .primary: inside a Link, .primary is the tint, too faint on the pill.
            Text(words).font(.footnote.weight(.semibold)).foregroundStyle(Color.primary).lineLimit(1).minimumScaleFactor(0.8)
        }
        .padding(.horizontal, 10).padding(.vertical, 7)
        .frame(maxWidth: .infinity)
        .background(Color.secondary.opacity(0.15), in: Capsule())
    }
}

/// The round check a task has in the gallery: what the widget draws, with nothing to run.
struct TaskCheckMark: View {
    var body: some View {
        Image(systemName: "circle").font(.body).foregroundStyle(.secondary)
    }
}

// MARK: Word of the day

/// The Word of the day widget: the word, the respelling and part of speech where there is room, and the meaning.
struct WordWidgetView: View {
    var entry: WordEntry
    var family: WidgetFamily

    var body: some View {
        switch family {
        #if os(iOS)
        case .accessoryInline:
            if let w = entry.word { Text("\(w.word): \(w.definition)") }
            else { Text(entry.wordsOn ? "No word yet today" : Words.Texts.title) }
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                if let w = entry.word {
                    Text(w.word).font(.headline).lineLimit(1).minimumScaleFactor(0.7)
                    Text(w.definition).font(.caption).lineLimit(2)
                } else {
                    Text(Words.Texts.title).font(.headline).lineLimit(1)
                    Text(entry.wordsOn ? Words.Texts.noneYet : Words.Texts.off).font(.caption).lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        #endif
        case .systemMedium:
            home(wordFont: .title.weight(.bold), definitionFont: .subheadline, lines: 3)
        default:
            home(wordFont: .title3.weight(.bold), definitionFont: .caption, lines: 4)
        }
    }

    private func home(wordFont: Font, definitionFont: Font, lines: Int) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(Words.Texts.title).font(.caption2.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
            if let w = entry.word {
                Text(w.word).font(wordFont).lineLimit(1).minimumScaleFactor(0.6)
                if let d = w.detail { Text(d).font(.caption).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8) }
                Text(w.definition).font(definitionFont).lineLimit(lines).padding(.top, 2)
            } else {
                Text(entry.wordsOn ? Words.Texts.widgetNone : Words.Texts.off).font(.footnote).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

// MARK: Capture and Ask on the Lock Screen

#if os(iOS)
/// One icon on the Lock Screen that opens Capture or the Assistant.
struct CircleLinkView: View {
    var symbol: String
    var name: String

    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            Image(systemName: symbol).font(.title2.weight(.semibold))
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
    }
}
#endif

// MARK: samples

/// Made-up data for the widget gallery's previews (placeholders) and the app's Debug gallery.
enum WidgetSamples {
    static func word(on date: Date = Date()) -> WordOfDay {
        WordOfDay(date: ISO.localDay(date), word: "petrichor", partOfSpeech: "noun", pronunciation: "PET-ri-kor",
                  definition: "The pleasant, earthy smell that rises when rain falls on dry ground.")
    }

    /// Made-up weather: 41° and partly cloudy where the device counts in Fahrenheit.
    static func weather(at now: Date = Date()) -> WidgetWeather {
        WidgetWeather(at: now, symbol: "cloud.sun.fill", condition: "Partly Cloudy", celsius: 5, highCelsius: 7.2, lowCelsius: 0.6,
                      precipitationChance: 0.1)
    }

    /// Made-up machines: two fine, one with its backup down.
    static func tech(trouble: Bool = true) -> TechBrief {
        let machines = [("nas", trouble ? TechTone.danger : .ok), ("server", .ok), ("desktop", .ok), ("router", .ok), ("printer", .ok)]
            .map { TechBrief.Line(id: $0.0, text: $0.0, tone: $0.1) }
        return TechBrief(tone: trouble ? .danger : .ok, label: trouble ? "1 thing needs a look" : "All good",
                         watched: "5 machines, 9 checks",
                         looks: trouble ? [TechBrief.Line(id: "l1", text: "nas backup down", tone: .danger)] : [],
                         machines: machines)
    }

    /// Made-up machines with nas's check down and acknowledged, read by the widget's own rule (`TechBrief.make`): the
    /// light gray, nothing named, nas's mark gray among the others.
    static func ackedTech(now: Date = Date()) -> TechBrief? {
        func ping(_ host: String, _ state: String) -> Entity {
            Entity(id: "m-\(host)", kind: .monitor, fields: ["name": .string("\(host) ping"), "type": "ping", "target": .string(host),
                                                             "host": .string(host), "state": .string(state)])
        }
        let monitors = [ping("nas", "down"), ping("server", "up"), ping("desktop", "up"), ping("router", "up"), ping("printer", "up")]
        let at = ISO.string(now.addingTimeInterval(-3600))
        let incident = Entity(id: "i-nas", kind: .incident, fields: ["monitor_id": "m-nas", "name": "nas ping", "opened_at": .string(at),
                                                                     "acknowledged_at": .string(at)])
        return TechBrief.make(things: Tech.localThings(monitors: monitors, sensors: []), monitors: monitors, incidents: [incident], sensors: [], now: now)
    }

    static func today(at now: Date = Date(), word: Bool = true, unprocessed: Int = 2, options: TodayWidgetOptions = .standard,
                      weather: Bool = true, trouble: Bool = false) -> TodayEntry {
        let day = Calendar.current.startOfDay(for: now)
        func at(_ h: Int, _ m: Int = 0) -> Date { Calendar.current.date(bySettingHour: h, minute: m, second: 0, of: day) ?? now }
        let events = [
            TodayWidgetSnapshot.Event(id: "e1", title: "Jamie visiting", start: day, end: day.addingTimeInterval(86_400), allDay: true),
            TodayWidgetSnapshot.Event(id: "e2", title: "Lunch with Alex", start: at(12, 30), end: at(13, 30), allDay: false),
            TodayWidgetSnapshot.Event(id: "e3", title: "Dentist", start: at(15), end: at(16), allDay: false),
            TodayWidgetSnapshot.Event(id: "e4", title: "Robin's recital", start: at(18), end: at(19, 30), allDay: false),
        ]
        let tasks = ["Call Alex about Saturday", "Renew the car registration", "Book Robin's checkup", "Water the plants", "Send the invoice"]
            .enumerated().map { TodayWidgetSnapshot.Task(id: "t\($0.offset)", title: $0.element) }
        let snapshot = TodayWidgetSnapshot(day: ISO.localDay(now), events: events, tasks: tasks, wordsOn: word, word: word ? self.word(on: now) : nil,
                                           tech: tech(trouble: trouble))
        let line = TodayBoard.LineWords(label: .next, lead: "Next: ", title: "Lunch with Alex", when: "at \(TodayBoard.deviceClock(at(12, 30)))", aside: "in 46 min")
        return TodayEntry(date: at(11, 44), line: line, snapshot: snapshot, unprocessed: unprocessed, options: options,
                          weather: weather ? self.weather(at: at(11, 30)) : nil)
    }
}
