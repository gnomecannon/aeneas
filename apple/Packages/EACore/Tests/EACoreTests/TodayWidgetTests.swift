import XCTest
@testable import EACore

/// The Today widget's data and choices (CONTRACT.md, Home and Lock Screen widgets): Tech in brief, the weather, each
/// part's Always, Only when unlocked or Off, and the words a locked screen gets.
final class TodayWidgetTests: XCTestCase {
    private let now = ISO.date("2026-12-08T17:00:00.000Z")!

    // MARK: snapshot

    func testASnapshotFromBeforeTechAndTheOrderStillReads() throws {
        let old = #"{"day":"2026-12-08","events":[],"tasks":[{"id":"t1","title":"Call Jamie","timing":""}],"wordsOn":false}"#
        let s = try JSONCoding.decode(TodayWidgetSnapshot.self, from: Data(old.utf8))
        XCTAssertEqual(s.tasks.map(\.title), ["Call Jamie"])
        XCTAssertNil(s.tech)
        XCTAssertEqual(s.order, TodaySetting.standard.order)
    }

    func testTheCardsFollowTodaysOrderEachOnce() {
        let s = TodayWidgetSnapshot(day: "2026-12-08", order: ["now", "todo", "word", "todo", "schedule", "mystery"])
        XCTAssertEqual(s.cardOrder, [.todo, .word, .schedule, .tech, .needs, .sofar, .coming])
    }

    func testOffPartsAndPartsWithNothingToDrawAreLeftOut() {
        let day = ISO.localDay(now)
        var s = TodayWidgetSnapshot(day: day, order: ["now", "todo", "tech", "schedule", "word"])
        var o = TodayWidgetOptions.standard
        // No Tech brief (nothing watched) and no word: neither is drawn.
        XCTAssertEqual(o.cards(s, at: now), [.todo, .events])
        s.tech = TechBrief(tone: .ok, label: "All good", watched: "1 machine", looks: [], machines: [])
        s.wordsOn = true
        s.word = WordOfDay(date: day, word: "petrichor", definition: "The smell of rain on dry ground.")
        XCTAssertEqual(o.cards(s, at: now), [.todo, .tech, .events, .word])
        o.todo = .off
        o.word = .off
        XCTAssertEqual(o.cards(s, at: now), [.tech, .events])
        // Yesterday's word is not today's.
        o.word = .always
        XCTAssertEqual(o.cards(s, at: now.addingTimeInterval(86_400)), [.tech, .events])
    }

    func testOnlyWhenUnlockedShowsWordsOnlyWhileUnlocked() {
        XCTAssertTrue(WidgetPartShow.always.detailed(locked: true))
        XCTAssertTrue(WidgetPartShow.unlocked.detailed(locked: false))
        XCTAssertFalse(WidgetPartShow.unlocked.detailed(locked: true))
        XCTAssertFalse(WidgetPartShow.off.detailed(locked: false))
        XCTAssertTrue(TodayWidgetOptions.standard.anyPrivate)
        XCTAssertFalse(TodayWidgetOptions(next: .always, events: .always, todo: .always, tech: .always).anyPrivate)
    }

    func testALockedScreenGetsCountsWithNothingNamed() {
        let day = Calendar.current.startOfDay(for: now)
        let later = now.addingTimeInterval(3600), past = now.addingTimeInterval(-7200)
        let s = TodayWidgetSnapshot(day: ISO.localDay(now), events: [
            .init(id: "a", title: "Lunch with Alex", start: later, end: later.addingTimeInterval(1800), allDay: false),
            .init(id: "b", title: "Dentist", start: past, end: past.addingTimeInterval(600), allDay: false),
            .init(id: "c", title: "Jamie visiting", start: day, end: day.addingTimeInterval(86_400), allDay: true),
        ], tasks: [.init(id: "t1", title: "Call Jamie"), .init(id: "t2", title: "Water the plants")])
        XCTAssertEqual(s.lockedEvents(at: now), "2 more events today")
        XCTAssertEqual(s.lockedTasks(at: now), "2 to do")
        XCTAssertEqual(TodayWidgetSnapshot(day: ISO.localDay(now)).lockedEvents(at: now), TodayBoard.nothingElse)
        XCTAssertEqual(TodayWidgetSnapshot(day: ISO.localDay(now)).lockedTasks(at: now), "Nothing to do")
    }

    func testTheLockedNextLineNamesNothing() {
        let next = TodayBoard.LineWords(label: .next, lead: "Next: ", title: "Dentist", when: "at 3:00 PM", aside: "in 46 min")
        XCTAssertEqual(next.lockedText, "Next at 3:00 PM, in 46 min")
        let during = TodayBoard.LineWords(label: .now, lead: "", title: "Dentist", when: "until 4:00 PM", aside: "12 min left")
        XCTAssertEqual(during.lockedText, "On now until 4:00 PM, 12 min left")
        let doing = TodayBoard.LineWords(label: .doing, lead: "Doing: ", title: "Taxes", when: "", aside: "")
        XCTAssertEqual(doing.lockedText, "Doing a task")
        let clear = TodayBoard.LineWords(label: .today, lead: "", title: "Free all afternoon", when: "", aside: "")
        XCTAssertEqual(clear.lockedText, "Free all afternoon")
        for w in [next, during, doing] { XCTAssertFalse(w.lockedText.contains(w.title)) }
    }

    // MARK: Tech in brief

    private func monitor(_ id: String, _ name: String, host: String, state: String) -> Entity {
        Entity(id: id, kind: .monitor, fields: ["name": .string(name), "type": "ping", "target": .string(host), "host": .string(host), "state": .string(state)])
    }

    func testNothingWatchedHasNoBrief() {
        XCTAssertNil(TechBrief.make(things: [], monitors: [], incidents: [], sensors: [], now: now))
    }

    func testAllGoodListsEveryMachine() throws {
        let monitors = [monitor("m1", "server ping", host: "server", state: "up"), monitor("m2", "nas ping", host: "nas", state: "up")]
        let things = Tech.localThings(monitors: monitors, sensors: [])
        let b = try XCTUnwrap(TechBrief.make(things: things, monitors: monitors, incidents: [], sensors: [], now: now))
        XCTAssertEqual(b.tone, .ok)
        XCTAssertEqual(b.label, "All good")
        XCTAssertEqual(b.watched, "2 machines, 2 checks")
        XCTAssertEqual(b.machines.map(\.text), ["nas", "server"])
        XCTAssertEqual(b.machines.map(\.tone), [.ok, .ok])
        XCTAssertTrue(b.looks.isEmpty)
        XCTAssertEqual(b.lockedWords, "Tech: all good")
    }

    func testAMachineDownComesFirstAndSaysWhat() throws {
        let monitors = [monitor("m1", "server ping", host: "server", state: "up"), monitor("m2", "nas ping", host: "nas", state: "down")]
        let incident = Entity(id: "i1", kind: .incident, fields: ["monitor_id": "m2", "name": "nas ping", "opened_at": "2026-12-08T16:00:00.000Z"])
        let closed = Entity(id: "i0", kind: .incident, fields: ["monitor_id": "m1", "name": "server ping", "closed_at": "2026-12-07T10:00:00.000Z"])
        let things = Tech.localThings(monitors: monitors, sensors: [])
        let b = try XCTUnwrap(TechBrief.make(things: things, monitors: monitors, incidents: [incident, closed], sensors: [], now: now))
        XCTAssertEqual(b.tone, .danger)
        XCTAssertEqual(b.label, "1 thing needs a look")
        XCTAssertEqual(b.looks.map(\.text), ["nas ping down"])
        XCTAssertEqual(b.machines.map(\.text), ["nas", "server"])
        XCTAssertEqual(b.machines.first?.tone, .danger)
        XCTAssertEqual(b.lockedWords, "Tech: 1 needs a look")
        XCTAssertFalse(b.lockedWords.contains("nas"))
    }

    func testTheHubsBackupCountsFromTheBoard() throws {
        let monitors = [monitor("m1", "server ping", host: "server", state: "up")]
        let things = [TechThing(name: "server", kind: .machine, monitors: ["m1"], hub: true)]
        let backup = [HubBackupLine(label: "Nightly copy", ok: false, at: nil, text: "failed last night")]
        let b = try XCTUnwrap(TechBrief.make(things: things, monitors: monitors, incidents: [], sensors: [], hubBackup: backup, now: now))
        XCTAssertEqual(b.tone, .danger)
        XCTAssertEqual(b.looks.map(\.text), ["This hub's backup needs a look"])
        XCTAssertEqual(b.machines.map(\.tone), [.danger])
    }

    /// Since 1.0.42 the widget leaves out what was acknowledged: the light still counts it, gray, but no line names it,
    /// and a machine whose only trouble is acknowledged gets the gray mark, not red.
    func testAcknowledgedIssuesStayOffTheWidget() throws {
        let monitors = [monitor("m1", "server ping", host: "server", state: "up"), monitor("m2", "nas ping", host: "nas", state: "down"),
                        monitor("m3", "box ping", host: "box", state: "down")]
        let acked = Entity(id: "i1", kind: .incident, fields: ["monitor_id": "m2", "name": "nas ping", "opened_at": "2026-12-08T16:00:00.000Z",
                                                                "acknowledged_at": "2026-12-08T17:00:00.000Z"])
        let things = Tech.localThings(monitors: monitors, sensors: [])
        // Only the acknowledged one: gray light, no lines, nas gray among the machines.
        let quiet = try XCTUnwrap(TechBrief.make(things: things, monitors: Array(monitors.prefix(2)), incidents: [acked], sensors: [], now: now))
        XCTAssertEqual(quiet.tone, .muted)
        XCTAssertEqual(quiet.label, "1 acknowledged")
        XCTAssertTrue(quiet.looks.isEmpty)
        XCTAssertEqual(quiet.machines.first { $0.text == "nas" }?.tone, .muted)
        XCTAssertEqual(quiet.machines.first { $0.text == "server" }?.tone, .ok)
        // One acknowledged and one not: only the one not acknowledged is named, and only its machine is red.
        let open = Entity(id: "i2", kind: .incident, fields: ["monitor_id": "m3", "name": "box ping", "opened_at": "2026-12-08T18:00:00.000Z"])
        let b = try XCTUnwrap(TechBrief.make(things: things, monitors: monitors, incidents: [acked, open], sensors: [], now: now))
        XCTAssertEqual(b.tone, .danger)
        XCTAssertEqual(b.looks.map(\.text), ["box ping down"])
        XCTAssertEqual(b.lockedWords, "Tech: 1 needs a look")
        XCTAssertEqual(b.machines.map(\.text), ["box", "server", "nas"])
        XCTAssertEqual(b.machines.map(\.tone), [.danger, .ok, .muted])
    }

    /// Today's Tech card opens to what is not acknowledged; a machine's check joined to an acknowledged incident counts as
    /// acknowledged, and a reading out of bounds keeps its machine red.
    func testTodayAndTheWidgetSkipOnlyWhatWasAcknowledged() {
        let monitors = [monitor("m1", "core ping", host: "core", state: "down"), monitor("m2", "core web", host: "core", state: "down")]
        var web = monitors[1]; web.fields["joined_incident"] = "i1"
        let inc = Entity(id: "i1", kind: .incident, fields: ["monitor_id": "m1", "name": "core ping", "acknowledged_at": "2026-12-08T17:00:00.000Z"])
        let all = [monitors[0], web]
        let acked = Tech.acknowledgedMonitors(monitors: all, incidents: [inc])
        XCTAssertEqual(acked, ["m1", "m2"])
        let t = TechThing(name: "core", kind: .machine, monitors: ["m1", "m2"], sensors: ["core.cpu.temp"])
        let byId = Dictionary(uniqueKeysWithValues: all.map { ($0.id, $0) })
        XCTAssertEqual(Tech.quietStatus(of: t, monitors: byId, sensors: [:], acknowledged: acked, now: now).tone, .muted)
        let hot = Entity(id: "s1", kind: .sensor, fields: ["name": "core.cpu.temp", "unit": "C", "max": 80, "last_value": 95, "state": "high",
                                                           "last_at": .string(ISO.string(now))])
        XCTAssertEqual(Tech.quietStatus(of: t, monitors: byId, sensors: ["core.cpu.temp": hot], acknowledged: acked, now: now).tone, .danger)
        let looks = Tech.needsALook(things: [t], monitors: all, incidents: [inc], sensors: [], now: now)
        XCTAssertEqual(looks.count, 1)
        XCTAssertTrue(Tech.unacknowledged(looks).isEmpty)
    }

    // MARK: weather

    func testTemperaturesFollowTheDevicesUnit() {
        XCTAssertEqual(WidgetWeather.degrees(5, locale: Locale(identifier: "en_US")), "41°")
        XCTAssertEqual(WidgetWeather.degrees(5, locale: Locale(identifier: "en_GB")), "5°")
        let w = WidgetWeather(at: now, symbol: "cloud", condition: "Cloudy", celsius: 5, highCelsius: 7.2, lowCelsius: 0.6)
        XCTAssertEqual(w.highLow(locale: Locale(identifier: "en_US")), "H 45° L 33°")
        XCTAssertEqual(WidgetWeather(at: now, symbol: "sun.max", condition: "Clear", celsius: 20).highLow(), "")
    }

    func testRainOnlyFromOneInFive() {
        var w = WidgetWeather(at: now, symbol: "cloud.rain", condition: "Rain", celsius: 10, precipitationChance: 0.14)
        XCTAssertNil(w.rainWords)
        w.precipitationChance = 0.36
        XCTAssertEqual(w.rainWords, "40% rain")
    }

    func testTheForecastHourTakesOverAndOldWeatherGoes() throws {
        let hours = (1...4).map { WidgetWeather.Hour(at: now.addingTimeInterval(Double($0) * 3600), celsius: 10 + Double($0), symbol: "sun.max") }
        let w = WidgetWeather(at: now, symbol: "cloud", condition: "Cloudy", celsius: 9, hours: hours)
        XCTAssertEqual(w.at(now.addingTimeInterval(1800))?.celsius, 9)
        XCTAssertEqual(w.at(now.addingTimeInterval(2 * 3600 + 600))?.celsius, 12)
        XCTAssertEqual(w.at(now.addingTimeInterval(2 * 3600 + 600))?.symbol, "sun.max")
        XCTAssertNil(w.at(now.addingTimeInterval(WidgetWeather.shownFor + 1)))
        XCTAssertTrue(w.isFresh(now: now.addingTimeInterval(60)))
        XCTAssertFalse(w.isFresh(now: now.addingTimeInterval(WidgetWeather.freshFor + 1)))
    }

    func testOnlyARoundedSpotIsSent() {
        let r = WidgetWeather.rounded(lat: 42.361145, lon: -71.057083)
        XCTAssertEqual(r.lat, 42.36, accuracy: 1e-9)
        XCTAssertEqual(r.lon, -71.06, accuracy: 1e-9)
    }
}
