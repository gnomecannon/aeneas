import WidgetKit
import SwiftUI
import AppIntents
import EACore

// The Today, Word of the day, Capture and Ask widgets (CONTRACT.md, Home and Lock Screen widgets). Each draws from the
// snapshot the app writes after each sync; none reaches the hub to read. Their views are in TodayWidgetViews.swift.

// MARK: Today

/// The Today widget at each minute of the next hour: the Next line from the plan the app wrote, as the Now and next
/// widget works it out, the events still to come at that minute, and the weather (read here, at most every half hour,
/// then moved on by the hour's forecast). It reads again when the weather is due, or after the hour.
struct TodayProvider: AppIntentTimelineProvider {
    private func entry(_ plan: NextLinePlan?, _ snapshot: TodayWidgetSnapshot?, at date: Date, options: TodayWidgetOptions,
                       weather: WidgetWeather?, note: WidgetWeatherNote?) -> TodayEntry {
        let plan = plan ?? NextLinePlan(day: "", started: nil, spans: [])
        return TodayEntry(date: date, line: plan.words(at: date), snapshot: snapshot ?? TodayWidgetSnapshot(day: ""),
                          unprocessed: SharedConfig.shared.unprocessedCount, options: options, weather: weather, weatherNote: note)
    }

    private func weather(_ options: TodayWidgetOptions) async -> (WidgetWeather?, WidgetWeatherNote?) {
        #if os(iOS)
        guard options.weather != .off else { return (nil, nil) }
        let read = await WidgetWeatherReader.current()
        return (read.weather, read.note)
        #else
        return (nil, nil)
        #endif
    }

    func placeholder(in context: Context) -> TodayEntry { WidgetSamples.today() }

    func snapshot(for configuration: TodayWidgetIntent, in context: Context) async -> TodayEntry {
        if context.isPreview { return WidgetSamples.today(options: configuration.options) }
        let c = SharedConfig.shared
        let (w, note) = await weather(configuration.options)
        return entry(c.nextLinePlan, c.todaySnapshot, at: Date(), options: configuration.options, weather: w, note: note)
    }

    func timeline(for configuration: TodayWidgetIntent, in context: Context) async -> Timeline<TodayEntry> {
        let c = SharedConfig.shared
        let options = configuration.options
        let plan = c.nextLinePlan, snapshot = c.todaySnapshot
        let (w, note) = await weather(options)
        let now = Date()
        var until = NextLinePlan.moments(from: now).last ?? now.addingTimeInterval(3600)
        if options.weather != .off {
            // Read again when the reading is due; a quarter of an hour on when there was none to show.
            let due = w.map { $0.at.addingTimeInterval(WidgetWeather.freshFor) } ?? now.addingTimeInterval(15 * 60)
            until = min(until, max(due, now.addingTimeInterval(5 * 60)))
        }
        let moments = NextLinePlan.moments(from: now).filter { $0 <= until }
        let entries = (moments.isEmpty ? [now] : moments).map { entry(plan, snapshot, at: $0, options: options, weather: w, note: note) }
        return Timeline(entries: entries, policy: .after(until))
    }
}

struct TodayWidget: Widget {
    /// Extra large is offered on the iPad and the Mac only; the iPhone leaves it out of its gallery.
    private var families: [WidgetFamily] {
        #if os(iOS)
        [.systemSmall, .systemMedium, .systemLarge, .systemExtraLarge, .accessoryRectangular, .accessoryInline]
        #else
        [.systemSmall, .systemMedium, .systemLarge, .systemExtraLarge]
        #endif
    }

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "com.gnomecannon.everythingapp.today", intent: TodayWidgetIntent.self, provider: TodayProvider()) { entry in
            TodayWidgetEntryView(entry: entry).containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Today")
        .description("The date, the weather, what is next, today's events, To do, Tech and Word of the day, with Capture and Ask. Hold it and choose Edit Widget to pick its parts.")
        .supportedFamilies(families)
    }
}

struct TodayWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    var entry: TodayEntry

    var body: some View {
        TodayWidgetView(entry: entry, family: family) { task in
            AnyView(
                Button(intent: WidgetDoneIntent(taskId: task.id)) { TaskCheckMark() }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Mark done")
            )
        }
        .widgetURL(WidgetLinks.today)
    }
}

// MARK: Word of the day

/// The word now, and again at midnight, when yesterday's word leaves until the app writes the new day's.
struct WordProvider: TimelineProvider {
    private func entry(at date: Date) -> WordEntry {
        let s = SharedConfig.shared.todaySnapshot
        return WordEntry(date: date, wordsOn: s?.wordsOn ?? false, word: s?.word(at: date))
    }
    func placeholder(in context: Context) -> WordEntry { WordEntry(date: Date(), wordsOn: true, word: WidgetSamples.word()) }
    func getSnapshot(in context: Context, completion: @escaping (WordEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : entry(at: Date()))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<WordEntry>) -> Void) {
        let now = Date()
        let midnight = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: now)) ?? now.addingTimeInterval(86_400)
        completion(Timeline(entries: [entry(at: now), entry(at: midnight)], policy: .after(midnight)))
    }
}

struct WordWidget: Widget {
    private var families: [WidgetFamily] {
        #if os(iOS)
        [.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline]
        #else
        [.systemSmall, .systemMedium]
        #endif
    }

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.gnomecannon.everythingapp.word", provider: WordProvider()) { entry in
            WordWidgetEntryView(entry: entry).containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName(Words.Texts.title)
        .description("Today's word with its meaning, while Word of the day is on. Lock Screen sizes too.")
        .supportedFamilies(families)
    }
}

struct WordWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    var entry: WordEntry

    var body: some View {
        WordWidgetView(entry: entry, family: family).widgetURL(WidgetLinks.today)
    }
}

// MARK: Capture and Ask on the Lock Screen

#if os(iOS)
/// Nothing to read: one entry, never refreshed.
struct StaticProvider: TimelineProvider {
    struct Entry: TimelineEntry { var date = Date() }
    func placeholder(in context: Context) -> Entry { Entry() }
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) { completion(Entry()) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) { completion(Timeline(entries: [Entry()], policy: .never)) }
}

struct CaptureCircleWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.gnomecannon.everythingapp.capture.circle", provider: StaticProvider()) { _ in
            CircleLinkView(symbol: WidgetLinks.captureSymbol, name: "Capture")
                .widgetURL(WidgetLinks.capture)
                .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("Capture")
        .description("Open Aeneas ready to capture.")
        .supportedFamilies([.accessoryCircular])
    }
}

struct AskCircleWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.gnomecannon.everythingapp.ask.circle", provider: StaticProvider()) { _ in
            CircleLinkView(symbol: WidgetLinks.askSymbol, name: "Ask")
                .widgetURL(WidgetLinks.ask)
                .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("Ask")
        .description("Open the Assistant ready to type.")
        .supportedFamilies([.accessoryCircular])
    }
}
#endif
