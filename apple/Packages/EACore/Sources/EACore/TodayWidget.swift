import Foundation

/// What the Today and Word of the day widgets draw (CONTRACT.md, Home and Lock Screen widgets), written by the app after
/// each sync (`SyncEngine.updateSnapshot`) to its app group. No widget reaches the hub to read. The Next line at the top
/// comes from `SharedConfig.nextLinePlan`, as the Now and next widget's does, and the count to sort from
/// `SharedConfig.unprocessedCount`.
public struct TodayWidgetSnapshot: Codable, Equatable, Sendable {
    /// An event of today that has not ended.
    public struct Event: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var title: String
        public var start: Date?
        public var end: Date?
        public var allDay: Bool
        public init(id: String, title: String, start: Date?, end: Date?, allDay: Bool) {
            self.id = id; self.title = title; self.start = start; self.end = end; self.allDay = allDay
        }
    }

    /// A task Today's To do card shows. `timing` is its repeat, reminder time and deadline (`WidgetDone.timing`), so the
    /// widget's check moves a repeating task to its next time as every other Done does.
    public struct Task: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var title: String
        public var timing: String
        public init(id: String, title: String, timing: String = "") { self.id = id; self.title = title; self.timing = timing }
    }

    /// The day the events and tasks are for, `YYYY-MM-DD`: past it, the widget says nothing about them.
    public var day: String
    /// Today's events that had not ended when it was written: the all-day ones first, then by start. More than the
    /// widget shows, so one that ends while the widget counts the minutes leaves room for the next.
    public var events: [Event]
    /// The tasks Today's To do card shows, in its order: the task you started first.
    public var tasks: [Task]
    /// Whether module `words` is on: the Word of the day widget says how to turn it on when it is off.
    public var wordsOn: Bool
    /// Today's word, while the module is on and the day has one.
    public var word: WordOfDay?
    /// Tech in brief while Machines is on and something is watched, as Today's Tech card shows it.
    public var tech: TechBrief?
    /// Today's parts in the order Theme, Today puts them (`TodayPart` ids): the Today widget draws its parts in it.
    public var order: [String]

    public init(day: String, events: [Event] = [], tasks: [Task] = [], wordsOn: Bool = false, word: WordOfDay? = nil,
                tech: TechBrief? = nil, order: [String] = TodaySetting.standard.order) {
        self.day = day; self.events = events; self.tasks = tasks; self.wordsOn = wordsOn; self.word = word
        self.tech = tech; self.order = order
    }

    enum CodingKeys: String, CodingKey { case day, events, tasks, wordsOn, word, tech, order }

    /// A snapshot an older build wrote (before Tech and the order) still reads: the widget would otherwise draw an empty
    /// day until the app next ran.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        day = try c.decode(String.self, forKey: .day)
        events = try c.decodeIfPresent([Event].self, forKey: .events) ?? []
        tasks = try c.decodeIfPresent([Task].self, forKey: .tasks) ?? []
        wordsOn = try c.decodeIfPresent(Bool.self, forKey: .wordsOn) ?? false
        word = try? c.decodeIfPresent(WordOfDay.self, forKey: .word)
        tech = try? c.decodeIfPresent(TechBrief.self, forKey: .tech)
        order = (try? c.decodeIfPresent([String].self, forKey: .order)) ?? TodaySetting.standard.order
    }

    /// The parts of Today the widget can draw, in Today's order: the cards, each once, after the Next line.
    public var cardOrder: [TodayPart] {
        var seen = Set<TodayPart>()
        let named = order.compactMap(TodayPart.init(rawValue:)) + TodayPart.allCases
        return named.filter { $0 != .now && seen.insert($0).inserted }
    }

    /// How many events the Today widget shows, and how many the snapshot keeps.
    public static let shownEvents = 4
    public static let keptEvents = 8
    /// How many tasks the Today widget shows.
    public static let shownTasks = 5

    /// The events still to come or under way at `date`, the next first, at most `limit`. None on another day.
    public func events(at date: Date, limit: Int = shownEvents) -> [Event] {
        guard ISO.localDay(date) == day else { return [] }
        return Array(events.filter { $0.allDay || ($0.end ?? $0.start ?? .distantFuture) > date }.prefix(limit))
    }

    /// The tasks to show at `date`, at most `limit`. None on another day: the app writes the next day's.
    public func tasks(at date: Date, limit: Int = shownTasks) -> [Task] {
        guard ISO.localDay(date) == day else { return [] }
        return Array(tasks.prefix(limit))
    }

    /// Today's word at `date`: none on another day than its own.
    public func word(at date: Date) -> WordOfDay? {
        guard wordsOn, let w = word, w.date == ISO.localDay(date) else { return nil }
        return w
    }

    /// A Done tap on the widget: the task leaves the list at once.
    public func without(task id: String) -> TodayWidgetSnapshot {
        var s = self
        s.tasks.removeAll { $0.id == id }
        return s
    }
}

/// The tasks Today's To do card shows: the task you started (when it is in the lists and space chosen) and the other open
/// tasks, in To do's order. Today's card and the Today widget go by it.
public struct TodoCardTasks: Equatable, Sendable {
    public var current: Entity?
    /// Every open task the card counts, the task you started among them.
    public var open: [Entity]
    /// The open tasks after the task you started.
    public var rest: [Entity]
    /// As the card lists them: the task you started, then the rest.
    public var listed: [Entity] { (current.map { [$0] } ?? []) + rest }
}

extension SyncEngine {
    /// To do's tasks: those of the lists chosen for it (Theme, Today, Lists in To do), or of every list, in the space
    /// chosen with All, Personal and Work.
    public func todoCard(setting: TodaySetting, lists: [SourcesSetting.ReminderList], scope: TodoScope) -> TodoCardTasks {
        let match = setting.todoMatch(lists)
        func inCard(_ t: Entity) -> Bool { scope.contains(t.space) && (match?.contains(t) ?? true) }
        let all = list(.task)
        let open = TodayBoard.openTasks(match == nil && scope == .all ? all : all.filter(inCard))
        // The task you started, among To do's lists and in the space chosen; never the first task in To do.
        let current = match == nil && scope == .all ? startedTask : startedTask(where: inCard)
        return TodoCardTasks(current: current, open: open, rest: open.filter { $0.id != current?.id })
    }

    /// Whether work is set up, by the rule Tasks offers Work by (`TodoScope.workSetUp`): the hub's work space switch once
    /// it has answered (`workOn`), else whether any work task or Reminders list is here.
    public func todayWorkSetUp(workOn: Bool?) -> Bool {
        if let workOn { return workOn }
        var anyWorkList = false
        #if os(iOS) || os(macOS)
        anyWorkList = RemindersSync.shared.lists.contains(where: \.isWork)
        #endif
        return TodoScope.workSetUp(
            workOn: nil,
            anyWorkTask: kept("tasks.anyWork", kinds: [.task]) { tasks.contains { $0.space == .work } },
            anyWorkList: anyWorkList
        )
    }

    /// Today's word on this device: the newest synced word for today from the owner's kinds of words, while module
    /// `words` is on.
    public func wordToday(now: Date = Date()) -> Entity? {
        guard (config.modules ?? []).isOn(.words) else { return nil }
        return Words.today(list(.word), kinds: config.wordKinds, day: ISO.localDay(now))
    }

    /// The snapshot the Today and Word of the day widgets draw, as Today shows the day now: its events not ended, the
    /// tasks its To do card lists (by Today's setting and the last All, Personal or Work chosen on this device), and
    /// today's word. A task whose Done was tapped on a widget and not taken yet stays off.
    public func todayWidgetSnapshot(now: Date = Date()) -> TodayWidgetSnapshot {
        let events = localDay(now, now: now).events
            .filter { e in (e.bool("all_day") ?? false) || (e.date("end") ?? e.date("start") ?? .distantFuture) > now }
            .sorted { a, b in
                let ad = a.bool("all_day") ?? false, bd = b.bool("all_day") ?? false
                if ad != bd { return ad }
                let sa = a.date("start") ?? .distantPast, sb = b.date("start") ?? .distantPast
                return sa != sb ? sa < sb : a.id < b.id
            }
            .prefix(TodayWidgetSnapshot.keptEvents)
            .map { TodayWidgetSnapshot.Event(id: $0.id, title: $0.str("title"), start: $0.date("start"), end: $0.date("end"), allDay: $0.bool("all_day") ?? false) }
        let setting = config.feel?.shownToday ?? .standard
        let offered = setting.todoScopesShown(workSetUp: todayWorkSetUp(workOn: workSpaceOn))
        let scope = TodoScope.current(remembered: TodoScope.remembered()?.rawValue, offered: offered)
        let tapped = Set(config.pendingWidgetDones.map(\.taskId))
        let tasks = todoCard(setting: setting, lists: sources?.lists ?? [], scope: scope).listed
            .filter { !tapped.contains($0.id) }
            .prefix(TodayWidgetSnapshot.shownTasks)
            .map { TodayWidgetSnapshot.Task(id: $0.id, title: $0.str("title"), timing: WidgetDone.timing(of: $0)) }
        let wordsOn = (config.modules ?? []).isOn(.words)
        return TodayWidgetSnapshot(day: ISO.localDay(now), events: Array(events), tasks: Array(tasks), wordsOn: wordsOn,
                                   word: wordToday(now: now).flatMap(WordOfDay.init)?.short, tech: techBrief(now: now),
                                   order: setting.parts.map(\.rawValue))
    }
}

// MARK: Tech in brief

/// What the last Tech board (`GET /ops`) said that is not synced: the hub's grouping of machines, services and places,
/// and its own backup lines.
public struct TechBoardCopy: Equatable, Sendable {
    public var things: [TechThing]?
    public var hubBackup: [HubBackupLine]
    public init(things: [TechThing]?, hubBackup: [HubBackupLine]) { self.things = things; self.hubBackup = hubBackup }
}

/// Tech for the Today widget (CONTRACT.md, Home and Lock Screen widgets): Today's Tech light ("All good", "2 things
/// need a look"), what needs a look, and each machine with how it is doing, by the same rules as Tech's Overview.
public struct TechBrief: Codable, Equatable, Sendable {
    /// One machine, or one thing that needs a look.
    public struct Line: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        /// A machine's name, or what needs a look ("nas backup down").
        public var text: String
        public var tone: TechTone
        public init(id: String, text: String, tone: TechTone) { self.id = id; self.text = text; self.tone = tone }
    }

    /// The light: red while something down is not acknowledged, yellow for readings only, gray once all are
    /// acknowledged, green when nothing needs a look.
    public var tone: TechTone
    /// What the light says: "All good", "2 things need a look", "1 acknowledged".
    public var label: String
    /// What is watched: "5 machines, 12 checks, 3 readings".
    public var watched: String
    /// What needs a look and is not acknowledged, at most `keptLooks` (since 1.0.42: an acknowledged one stays in Tech).
    public var looks: [Line]
    /// Every machine (not services or places), those with a problem first, then by name. A machine whose only trouble
    /// is acknowledged has the gray mark, as on Today, not red.
    public var machines: [Line]

    public init(tone: TechTone, label: String, watched: String, looks: [Line], machines: [Line]) {
        self.tone = tone; self.label = label; self.watched = watched; self.looks = looks; self.machines = machines
    }

    public static let keptLooks = 6

    /// The light in a few words with nothing named, for a locked screen: "Tech: all good", "Tech: 2 need a look".
    public var lockedWords: String {
        let open = looks.filter { $0.tone != .muted }.count
        switch tone {
        case .ok: return "Tech: all good"
        case .danger, .warn: return open > 0 ? "Tech: \(open) need\(open == 1 ? "s" : "") a look" : "Tech: \(label.lowercased())"
        case .muted: return "Tech: \(label.lowercased())"
        }
    }

    /// Tech in brief, or nil while nothing is watched (no machine and no check), when Today leaves its Tech card out.
    /// `incidents` may hold closed ones: only open incidents count.
    public static func make(things: [TechThing], monitors: [Entity], incidents: [Entity], sensors: [Entity],
                            hubBackup: [HubBackupLine] = [], now: Date = Date()) -> TechBrief? {
        guard !(things.isEmpty && monitors.isEmpty) else { return nil }
        let open = incidents.filter { ($0.string("closed_at") ?? "").isEmpty }
        let looks = Tech.needsALook(things: things, monitors: monitors, incidents: open, sensors: sensors, hubBackup: hubBackup, now: now)
        let light = Tech.light(looks: looks, things: things, monitors: monitors, sensors: sensors)
        let byMonitor = Dictionary(monitors.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let bySensor = Dictionary(sensors.map { ($0.str("name"), $0) }, uniquingKeysWith: { a, _ in a })
        let acked = Tech.acknowledgedMonitors(monitors: monitors, incidents: open)
        let rank: [TechTone: Int] = [.danger: 0, .warn: 1, .ok: 2, .muted: 3]
        let machines = things.filter { $0.kind == .machine }
            .map { t in
                Line(id: t.name, text: t.label,
                     tone: Tech.quietStatus(of: t, monitors: byMonitor, sensors: bySensor, acknowledged: acked, hubBackup: hubBackup, now: now).tone)
            }
            .sorted { (rank[$0.tone] ?? 3, $0.text.lowercased()) < (rank[$1.tone] ?? 3, $1.text.lowercased()) }
        return TechBrief(
            tone: light.tone, label: light.label, watched: Tech.watched(things: things, monitors: monitors, sensors: sensors),
            looks: Tech.unacknowledged(looks).prefix(keptLooks).map { Line(id: $0.key, text: StyleGuard.dashes($0.title), tone: $0.tone) },
            machines: machines
        )
    }
}

extension SyncEngine {
    /// Tech in brief for the Today widget: while Machines is on, from the last Tech board when there is one, else from
    /// what is synced, with readings only while Sensors is on, as Today's Tech card has it.
    public func techBrief(now: Date = Date()) -> TechBrief? {
        let modules = config.modules ?? []
        guard modules.isOn(.homelab) else { return nil }
        let monitors = list(.monitor)
        let sensors = modules.isOn(.sensors) ? list(.sensor) : []
        let things = techBoard?.things ?? Tech.localThings(monitors: monitors, sensors: sensors)
        return TechBrief.make(things: things, monitors: monitors, incidents: list(.incident), sensors: sensors,
                              hubBackup: techBoard?.hubBackup ?? [], now: now)
    }
}

// MARK: What each Today widget shows

/// When a part of a Today widget shows (its Edit Widget choices): always, only while the device is unlocked (a locked
/// Lock Screen, StandBy or Today View gets a count with nothing named instead), or never.
public enum WidgetPartShow: String, Codable, Sendable, CaseIterable {
    case always, unlocked, off

    /// Whether the part shows its words now.
    public func detailed(locked: Bool) -> Bool { self == .always || (self == .unlocked && !locked) }
}

/// One Today widget's choices (CONTRACT.md, Home and Lock Screen widgets). Each widget placed has its own, so a large
/// one and a medium one under it can split the parts between them.
public struct TodayWidgetOptions: Equatable, Sendable {
    public var weather: WidgetPartShow
    /// The Next line under the date.
    public var next: WidgetPartShow
    /// The rest of today's events.
    public var events: WidgetPartShow
    public var todo: WidgetPartShow
    public var tech: WidgetPartShow
    public var word: WidgetPartShow
    /// Capture and Ask at the bottom.
    public var buttons: Bool

    public init(weather: WidgetPartShow = .always, next: WidgetPartShow = .unlocked, events: WidgetPartShow = .unlocked,
                todo: WidgetPartShow = .unlocked, tech: WidgetPartShow = .unlocked, word: WidgetPartShow = .always, buttons: Bool = true) {
        self.weather = weather; self.next = next; self.events = events; self.todo = todo; self.tech = tech; self.word = word
        self.buttons = buttons
    }

    /// A new widget's choices: weather and the word always; what is yours (the Next line, events, tasks, machines)
    /// only while unlocked.
    public static let standard = TodayWidgetOptions()

    /// The parts under the date and the Next line.
    public enum Card: String, Sendable { case tech, events, todo, word }

    /// The parts this widget draws, in Today's order (Theme, Today): those switched off left out, and those with
    /// nothing to draw (Tech while nothing is watched, Word of the day without a word today).
    public func cards(_ s: TodayWidgetSnapshot, at date: Date) -> [Card] {
        s.cardOrder.compactMap { part -> Card? in
            switch part {
            case .tech: return tech != .off && s.tech != nil ? .tech : nil
            case .schedule: return events != .off ? .events : nil
            case .todo: return todo != .off ? .todo : nil
            case .word: return word != .off && s.word(at: date) != nil ? .word : nil
            default: return nil
            }
        }
    }

    /// The choice for a part.
    public func show(_ card: Card) -> WidgetPartShow {
        switch card {
        case .tech: return tech
        case .events: return events
        case .todo: return todo
        case .word: return word
        }
    }

    /// Whether any part shows something only while unlocked: the widget then marks those words private, so the
    /// system draws the locked version on a locked device.
    public var anyPrivate: Bool { [weather, next, events, todo, tech, word].contains(.unlocked) }
}

extension TodayWidgetSnapshot {
    /// Events left today in words with nothing named, for a locked screen: "3 more events today".
    public func lockedEvents(at date: Date) -> String {
        let n = events(at: date, limit: Self.keptEvents).count
        return n == 0 ? TodayBoard.nothingElse : "\(n) more event\(n == 1 ? "" : "s") today"
    }

    /// Tasks in words with nothing named: "5 to do".
    public func lockedTasks(at date: Date) -> String {
        let n = tasks(at: date, limit: .max).count
        return n == 0 ? "Nothing to do" : "\(n) to do"
    }
}

extension TodayBoard.LineWords {
    /// The line with no title, for a locked screen: "Next at 12:30 PM, in 46 min", "On now until 4:00 PM, 46 min
    /// left", "Doing a task, 12 min left". A clear day names nothing, so it stays as it is.
    public var lockedText: String {
        func tail(_ s: String) -> String { s.isEmpty ? "" : ", " + s }
        switch label {
        case .today: return text
        case .next: return "Next" + (when.isEmpty ? "" : " " + when) + tail(aside)
        case .now: return "On now" + (when.isEmpty ? "" : " " + when) + tail(aside)
        case .doing: return "Doing a task" + tail(aside)
        }
    }
}
