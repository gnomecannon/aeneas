import XCTest
@testable import EACore

/// Word of the day on the device (CONTRACT.md, Word of the day) and the Today widget's snapshot (Home and Lock Screen
/// widgets).
final class WordsTests: XCTestCase {
    private func word(_ id: String, day: String, word: String, category: String, created: String) -> Entity {
        Entity(id: id, kind: .word, created_at: created, fields: [
            "date": .string(day), "word": .string(word), "definition": "A meaning.", "category": .string(category),
        ])
    }

    func testKindsAreSplitTidiedAndNamedOnceAsTheHubDoes() {
        XCTAssertEqual(Words.kindsList("legal terms,  music   theory; Legal Terms\nwords from Latin"),
                       ["legal terms", "music theory", "words from Latin"])
        XCTAssertEqual(Words.kindsList(" , ; "), [Words.defaultKinds])
        XCTAssertEqual(Words.kindsList(""), [Words.defaultKinds])
    }

    func testTodaysWordIsTheNewestForTheDayOfAKindChosenNow() {
        let day = "2026-12-08"
        let older = word("a", day: day, word: "petrichor", category: "music theory", created: "2026-12-08T06:00:00.000Z")
        let newer = word("b", day: day, word: "ostinato", category: "Music Theory", created: "2026-12-08T09:00:00.000Z")
        let legal = word("c", day: day, word: "estoppel", category: "legal terms", created: "2026-12-08T10:00:00.000Z")
        let yesterday = word("d", day: "2026-12-07", word: "sonder", category: "music theory", created: "2026-12-08T11:00:00.000Z")
        let all = [older, newer, legal, yesterday]
        XCTAssertEqual(Words.today(all, kinds: "music theory", day: day)?.id, "b")
        XCTAssertEqual(Words.today(all, kinds: "legal terms, music theory", day: day)?.id, "c")
        // Kinds not read from the hub yet: any kind.
        XCTAssertEqual(Words.today(all, kinds: nil, day: day)?.id, "c")
        // A word of a kind no longer chosen is not today's.
        XCTAssertNil(Words.today(all, kinds: "words from Latin", day: day))
        XCTAssertNil(Words.today(all, kinds: nil, day: "2026-12-09"))
    }

    func testTheWidgetShowsTheWordOnlyOnItsDayAndWhileTheModuleIsOn() {
        let now = Date()
        let today = ISO.localDay(now)
        let w = WordOfDay(date: today, word: "petrichor", definition: "A meaning.")
        XCTAssertEqual(TodayWidgetSnapshot(day: today, wordsOn: true, word: w).word(at: now), w)
        XCTAssertNil(TodayWidgetSnapshot(day: today, wordsOn: false, word: w).word(at: now))
        XCTAssertNil(TodayWidgetSnapshot(day: today, wordsOn: true, word: w).word(at: now.addingTimeInterval(86_400 * 2)))
    }

    func testTheWidgetDropsEventsThatEndedAndAnotherDaysListsAndATaskMarkedDone() {
        let now = Date()
        let day = ISO.localDay(now)
        let events = [
            TodayWidgetSnapshot.Event(id: "all", title: "Jamie visiting", start: nil, end: nil, allDay: true),
            TodayWidgetSnapshot.Event(id: "done", title: "Ended", start: now.addingTimeInterval(-3600), end: now.addingTimeInterval(-60), allDay: false),
            TodayWidgetSnapshot.Event(id: "on", title: "Under way", start: now.addingTimeInterval(-600), end: now.addingTimeInterval(600), allDay: false),
            TodayWidgetSnapshot.Event(id: "next", title: "Lunch with Alex", start: now.addingTimeInterval(1800), end: now.addingTimeInterval(5400), allDay: false),
        ]
        let tasks = (1...7).map { TodayWidgetSnapshot.Task(id: "t\($0)", title: "Task \($0)") }
        let s = TodayWidgetSnapshot(day: day, events: events, tasks: tasks)
        XCTAssertEqual(s.events(at: now).map(\.id), ["all", "on", "next"])
        XCTAssertEqual(s.events(at: now, limit: 2).map(\.id), ["all", "on"])
        XCTAssertEqual(s.tasks(at: now).map(\.id), ["t1", "t2", "t3", "t4", "t5"])
        XCTAssertEqual(s.without(task: "t2").tasks(at: now).map(\.id), ["t1", "t3", "t4", "t5", "t6"])
        let tomorrow = now.addingTimeInterval(86_400 * 2)
        XCTAssertTrue(s.events(at: tomorrow).isEmpty)
        XCTAssertTrue(s.tasks(at: tomorrow).isEmpty)
    }
}
