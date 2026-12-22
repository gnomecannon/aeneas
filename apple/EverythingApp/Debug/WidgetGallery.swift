#if DEBUG && os(iOS)
import SwiftUI
import UIKit
import WidgetKit
import EACore

/// `-EAWidgetGallery <page>`, Debug builds only: the new widgets drawn in the app at their real sizes on the iPhone,
/// light and dark, with made-up data, for screenshots. Pages:
///   today        the Today widget, large, light above dark
///   today-trouble  large with a machine down, and large as a locked device draws it (Only when unlocked)
///   today-sizes  small and medium, light and dark, and medium with its parts split another way
///   today-empty  the Today widget with nothing left today, nothing to do and no word yet, light and dark
///   xl           the Today widget, extra large (iPad and Mac), at half size, light and dark
///   word         Word of the day, small and medium, light and dark, and small with no word yet and with the module off
///   lock         the Lock Screen widgets: Today inline and rectangular, Word of the day, and the Capture and Ask circles
///   lock-locked  the same Lock Screen as a locked device draws it
///   card         Today's Word of the day card: the word, no word yet, choosing, and the hub's sentence; card-dark too
@MainActor
enum WidgetGallery {
    static func show(_ model: AppModel, _ page: String) {
        Task {
            try? await Task.sleep(for: .seconds(2))
            let host = UIHostingController(rootView: WidgetGalleryPage(page: page).themedRoot()
                .environmentObject(model).environmentObject(model.engine))
            host.modalPresentationStyle = .fullScreen
            let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
            guard var top = (windows.first { $0.isKeyWindow } ?? windows.first)?.rootViewController else { return }
            while let shown = top.presentedViewController { top = shown }
            top.present(host, animated: false)
        }
    }

    /// Widget sizes on a 402 point wide iPhone, and the iPad's extra large.
    static let small = CGSize(width: 170, height: 170)
    static let medium = CGSize(width: 364, height: 170)
    static let large = CGSize(width: 364, height: 382)
    static let extraLarge = CGSize(width: 715, height: 342)
    static let rectangular = CGSize(width: 172, height: 76)
    static let inline = CGSize(width: 257, height: 26)
    static let circular = CGSize(width: 76, height: 76)

    /// The full sample word, as the sample hub has it.
    static let fullWord = WordOfDay(date: ISO.localDay(Date()), word: "petrichor", partOfSpeech: "noun", pronunciation: "PET-ri-kor",
                                    definition: "The pleasant, earthy smell that rises when rain falls on dry ground.",
                                    example: "After the storm, Jamie opened the window to let in the petrichor.",
                                    origin: "Coined in 1964 from Greek petra, stone, and ichor, the fluid said to flow in the veins of the gods.")
}

/// A home screen widget as the system draws it: its size, the content margins, and the widget's background.
private struct HomeWidget<Content: View>: View {
    var size: CGSize
    var scheme: ColorScheme
    @ViewBuilder var content: () -> Content

    var body: some View {
        content()
            .padding(16)
            .frame(width: size.width, height: size.height)
            .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .background(Color(uiColor: .systemBackground), in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .environment(\.colorScheme, scheme)
    }
}

private struct WidgetGalleryPage: View {
    var page: String

    private let wallpaper = LinearGradient(colors: [Color(red: 0.36, green: 0.52, blue: 0.78), Color(red: 0.62, green: 0.45, blue: 0.70)],
                                           startPoint: .topLeading, endPoint: .bottomTrailing)
    private let lockWallpaper = LinearGradient(colors: [Color(red: 0.10, green: 0.14, blue: 0.28), Color(red: 0.28, green: 0.16, blue: 0.36)],
                                               startPoint: .top, endPoint: .bottom)

    var body: some View {
        switch page {
        case "card", "card-dark": cards(page == "card" ? .light : .dark)
        case "lock": lock(locked: false)
        case "lock-locked": lock(locked: true)
        default:
            ScrollView {
                VStack(spacing: 14) { home }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
            }
            .background(wallpaper.ignoresSafeArea())
        }
    }

    @ViewBuilder private var home: some View {
        let s = WidgetGallery.self
        let check: (TodayWidgetSnapshot.Task) -> AnyView = { _ in AnyView(TaskCheckMark()) }
        switch page {
        case "today-trouble":
            let trouble = WidgetSamples.today(trouble: true)
            HomeWidget(size: s.large, scheme: .light) { TodayWidgetView(entry: trouble, family: .systemLarge, check: check) }
            HomeWidget(size: s.large, scheme: .dark) {
                TodayWidgetView(entry: trouble, family: .systemLarge, check: check).redacted(reason: .privacy)
            }
        case "today-acked":
            // Only an acknowledged check down: the widget names nothing and nas's mark is gray (since 1.0.42).
            let acked: TodayEntry = { var e = WidgetSamples.today(); e.snapshot.tech = WidgetSamples.ackedTech(); return e }()
            HomeWidget(size: s.large, scheme: .light) { TodayWidgetView(entry: acked, family: .systemLarge, check: check) }
            HomeWidget(size: s.large, scheme: .dark) { TodayWidgetView(entry: acked, family: .systemLarge, check: check) }
        case "today-sizes":
            let split = WidgetSamples.today(options: TodayWidgetOptions(weather: .off, next: .off, events: .off, todo: .off, tech: .always, word: .always))
            HStack(spacing: 24) {
                HomeWidget(size: s.small, scheme: .light) { TodayWidgetView(entry: WidgetSamples.today(), family: .systemSmall, check: check) }
                HomeWidget(size: s.small, scheme: .dark) { TodayWidgetView(entry: WidgetSamples.today(trouble: true), family: .systemSmall, check: check) }
            }
            HomeWidget(size: s.medium, scheme: .light) { TodayWidgetView(entry: WidgetSamples.today(), family: .systemMedium, check: check) }
            HomeWidget(size: s.medium, scheme: .dark) { TodayWidgetView(entry: WidgetSamples.today(trouble: true), family: .systemMedium, check: check) }
            HomeWidget(size: s.medium, scheme: .light) { TodayWidgetView(entry: split, family: .systemMedium, check: check) }
        case "today-empty":
            let empty = TodayEntry(date: WidgetSamples.today().date,
                                   line: TodayBoard.LineWords(label: .today, lead: "", title: "Free until 11:00 PM, 11 h 16 min", when: "", aside: ""),
                                   snapshot: TodayWidgetSnapshot(day: ISO.localDay(Date()), wordsOn: true), unprocessed: 0,
                                   weatherNote: .needsLocation)
            HomeWidget(size: s.large, scheme: .light) { TodayWidgetView(entry: empty, family: .systemLarge, check: check) }
            HomeWidget(size: s.large, scheme: .dark) { TodayWidgetView(entry: empty, family: .systemLarge, check: check) }
        case "xl":
            ForEach([ColorScheme.light, .dark], id: \.self) { scheme in
                HomeWidget(size: s.extraLarge, scheme: scheme) {
                    TodayWidgetView(entry: WidgetSamples.today(), family: .systemExtraLarge, check: check)
                }
                .scaleEffect(0.53)
                .frame(width: s.extraLarge.width * 0.53, height: s.extraLarge.height * 0.53)
            }
        case "word":
            let word = WordEntry(date: Date(), wordsOn: true, word: WidgetSamples.word())
            HStack(spacing: 24) {
                HomeWidget(size: s.small, scheme: .light) { WordWidgetView(entry: word, family: .systemSmall) }
                HomeWidget(size: s.small, scheme: .dark) { WordWidgetView(entry: word, family: .systemSmall) }
            }
            HomeWidget(size: s.medium, scheme: .light) { WordWidgetView(entry: word, family: .systemMedium) }
            HomeWidget(size: s.medium, scheme: .dark) { WordWidgetView(entry: word, family: .systemMedium) }
            HStack(spacing: 24) {
                HomeWidget(size: s.small, scheme: .light) {
                    WordWidgetView(entry: WordEntry(date: Date(), wordsOn: true, word: nil), family: .systemSmall)
                }
                HomeWidget(size: s.small, scheme: .dark) {
                    WordWidgetView(entry: WordEntry(date: Date(), wordsOn: false, word: nil), family: .systemSmall)
                }
            }
        default:
            HomeWidget(size: s.large, scheme: .light) { TodayWidgetView(entry: WidgetSamples.today(), family: .systemLarge, check: check) }
            HomeWidget(size: s.large, scheme: .dark) { TodayWidgetView(entry: WidgetSamples.today(), family: .systemLarge, check: check) }
        }
    }

    /// The Lock Screen: white on the wallpaper, as the system draws accessory widgets; `locked`, as a locked device
    /// draws them (the privacy redaction).
    private func lock(locked: Bool) -> some View {
        let s = WidgetGallery.self
        let word = WordEntry(date: Date(), wordsOn: true, word: WidgetSamples.word())
        let today = WidgetSamples.today(trouble: true)
        let noWeather = WidgetSamples.today(weather: false)
        return VStack(spacing: 18) {
            TodayWidgetView(entry: today, family: .accessoryInline, check: { _ in AnyView(EmptyView()) })
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
                .frame(width: s.inline.width, height: s.inline.height)
            Text(Date(), format: .dateTime.hour().minute())
                .font(.system(size: 88, weight: .semibold, design: .rounded))
            HStack(spacing: 12) {
                TodayWidgetView(entry: today, family: .accessoryRectangular, check: { _ in AnyView(EmptyView()) })
                    .frame(width: s.rectangular.width, height: s.rectangular.height)
                TodayWidgetView(entry: noWeather, family: .accessoryRectangular, check: { _ in AnyView(EmptyView()) })
                    .frame(width: s.rectangular.width, height: s.rectangular.height)
            }
            HStack(spacing: 12) {
                // The app has no Lock Screen backdrop for AccessoryWidgetBackground, so a circle stands in for it.
                CircleLinkView(symbol: WidgetLinks.captureSymbol, name: "Capture").frame(width: s.circular.width, height: s.circular.height)
                    .background(Circle().fill(.white.opacity(0.18)))
                CircleLinkView(symbol: WidgetLinks.askSymbol, name: "Ask").frame(width: s.circular.width, height: s.circular.height)
                    .background(Circle().fill(.white.opacity(0.18)))
                WordWidgetView(entry: word, family: .accessoryRectangular).frame(width: s.rectangular.width, height: s.rectangular.height)
            }
            Spacer()
        }
        .padding(.top, 24)
        .foregroundStyle(.white)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .redacted(reason: locked ? .privacy : [])
        .background(lockWallpaper.ignoresSafeArea())
        .environment(\.colorScheme, .dark)
    }

    /// Today's Word of the day card in each of its states.
    private func cards(_ scheme: ColorScheme) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                WordOfDayCard(word: WidgetGallery.fullWord)
                WordOfDayCard(word: nil)
                WordOfDayCard(word: nil, choosing: true)
                WordOfDayCard(word: nil, problem: "The hub's local model did not answer, so there is no word yet. Try again in a moment.")
            }
            .padding(16)
        }
        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
        .environment(\.colorScheme, scheme)
    }
}
#endif
