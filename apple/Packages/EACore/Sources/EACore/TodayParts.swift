import Foundation

/// A part of Today, by its id in the setting, in the order Today has by default. `now` is the line at the top (what is
/// on now or next, and the free time): it is drawn above the cards whenever it is shown, so its place in the order
/// changes nothing. Tech is drawn only while it has something to show (Machines on and something watched), whatever
/// the setting says. `word` (since 2026-12-08) is Word of the day: drawn, and listed in the editor, only while module
/// `words` is on. The same parts as `TODAY_PARTS` in packages/shared/src/today.ts.
public enum TodayPart: String, CaseIterable, Codable, Sendable, Identifiable, Hashable {
    case now, tech, needs, schedule, todo, sofar, coming, word

    public var id: String { rawValue }

    /// The line at the top.
    public static let top = TodayPart.now

    /// Whether Theme, Today lists a part: Word of the day only while module `words` is on. The web's `todayListed`.
    public func isListed(words: Bool) -> Bool { self != .word || words }
    /// The cards in their default order: every part but the line at the top.
    public static let cards: [TodayPart] = allCases.filter { $0 != top }
}

/// What Today shows and in what order: one setting for every device, `today` in the feel setting (CONTRACT.md, Feel).
/// The rules here are the ones in `packages/shared/src/today.ts`, which the hub checks by and the web client draws and
/// edits by; tests on both sides keep the two and the contract the same.
public struct TodaySetting: Codable, Equatable, Sendable {
    /// How many ids each list may hold: room for parts a newer app may add.
    public static let maxIds = 40

    /// The parts in the order chosen. A part left out goes in its default place; an id this build does not know is
    /// skipped.
    public var order: [String]
    /// The parts not drawn.
    public var hidden: [String]
    /// Which Reminders lists fill the To do card (gnomecannon/aeneas#28): nil is every list, as before; else the keys of
    /// the lists chosen, and `none` for the tasks in no list (TaskLists.swift). Always sent, null for every list, so
    /// the hub hears the change; a body from an app before it leaves it out and the hub keeps the choice it has.
    public var todoLists: [String]?
    /// Whether Work tasks show on Today (Theme, Today, "Work tasks on Today"): on unless switched off. Off keeps the To
    /// do card to Personal and takes away its All, Personal and Work buttons. Always sent, so the hub hears a change
    /// back to on; a body from an app before it leaves it out and the hub keeps the value it has.
    public var todoWork: Bool

    public init(order: [String], hidden: [String], todoLists: [String]? = nil, todoWork: Bool = true) {
        self.order = order; self.hidden = hidden; self.todoLists = todoLists; self.todoWork = todoWork
    }

    /// Today as it was before it could be changed: every part shown, in the default order.
    public static let standard = TodaySetting(order: TodayPart.allCases.map(\.rawValue), hidden: [])

    /// Whether it keeps the rules: `order` and `hidden` are each a list of at most 40 part ids, each named once in its
    /// list; `todoLists`, when there, is a choice of lists (`ListChoices.isValid`); `todo_work`, when there, is true or
    /// false (a decoding rule). An id this build does not know is
    /// fine: a newer app may have put it there, and it is only skipped when Today is drawn.
    public var isValid: Bool {
        [order, hidden].allSatisfy { list in
            list.count <= Self.maxIds && list.allSatisfy(BarScreen.isId) && Set(list).count == list.count
        } && (todoLists.map(ListChoices.isValid) ?? true)
    }

    enum CodingKeys: String, CodingKey { case order, hidden, todo_lists, todo_work }

    /// A value that breaks a rule does not decode, so what reads it (`try?`) falls back to the default.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        order = try c.decode([String].self, forKey: .order)
        hidden = try c.decode([String].self, forKey: .hidden)
        todoLists = try c.decodeIfPresent([String].self, forKey: .todo_lists)
        // Absent is on; when there it must be true or false (null breaks the rule, as `readToday` says).
        todoWork = c.contains(.todo_work) ? try c.decode(Bool.self, forKey: .todo_work) : true
        guard isValid else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Today's setting breaks a rule"))
        }
    }

    /// `todo_lists` is written as null for every list, and `todo_work` always: left out, the hub would keep the lists
    /// chosen before, or Work switched off.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(order, forKey: .order)
        try c.encode(hidden, forKey: .hidden)
        try c.encode(todoLists, forKey: .todo_lists)
        try c.encode(todoWork, forKey: .todo_work)
    }

    /// The setting with the To do card's lists chosen: nil for every list, else the choice.
    public func withTodoLists(_ chosen: [String]?) -> TodaySetting {
        TodaySetting(order: order, hidden: hidden, todoLists: chosen, todoWork: todoWork)
    }

    /// The setting with Work tasks on Today switched on or off.
    public func withTodoWork(_ on: Bool) -> TodaySetting {
        TodaySetting(order: order, hidden: hidden, todoLists: todoLists, todoWork: on)
    }

    /// Whether the To do card offers All, Personal and Work: work is set up (`TodoScope.workSetUp`) and Work tasks on
    /// Today is on.
    public func todoScopesShown(workSetUp: Bool) -> Bool { workSetUp && todoWork }

    /// The test for the To do card's tasks: nil while it holds every list.
    public func todoMatch(_ lists: [SourcesSetting.ReminderList]) -> TaskListMatch? {
        todoLists.map { TaskListMatch($0, lists: lists) }
    }

    /// Every part in the order chosen: the line at the top first, wherever `order` puts it, then the cards `order`
    /// names, in its order, and each card it leaves out in its default place, right after the card before it in the
    /// default order (first, for the first card). Ids this build does not know are skipped.
    public var parts: [TodayPart] { [TodayPart.top] + cardOrder }

    /// Every card in its order, the hidden ones too: the list the editor shows.
    public var cardOrder: [TodayPart] {
        var cards: [TodayPart] = []
        for id in order {
            if let p = TodayPart(rawValue: id), p != TodayPart.top, !cards.contains(p) { cards.append(p) }
        }
        for (i, c) in TodayPart.cards.enumerated() where !cards.contains(c) {
            let at = i == 0 ? 0 : (cards.firstIndex(of: TodayPart.cards[i - 1]) ?? -1) + 1
            cards.insert(c, at: at)
        }
        return cards
    }

    /// The parts drawn, in their order: every part not hidden.
    public var shown: [TodayPart] { parts.filter { !hidden.contains($0.rawValue) } }

    /// Whether the line at the top is drawn.
    public var showsTop: Bool { !hidden.contains(TodayPart.top.rawValue) }

    /// The cards drawn, in their order (Tech still only while it has something to show).
    public var cards: [TodayPart] { shown.filter { $0 != TodayPart.top } }

    /// Whether it draws Today as the default does: every part shown, the cards in their default order.
    public var isStandard: Bool {
        cardOrder == TodayPart.cards && !TodayPart.allCases.contains { hidden.contains($0.rawValue) }
    }

    /// The setting with the cards in a new order. The line at the top is written first; a card left out of `cards`
    /// goes in its default place. Ids this build does not know stay in `order`, each after the part it followed, so a
    /// part a newer app added keeps its place.
    public func withOrder(_ cards: [TodayPart]) -> TodaySetting {
        let parts = TodaySetting(order: ([TodayPart.top] + cards).map(\.rawValue), hidden: []).parts
        var after: [String: [String]] = [:]
        let start = ""
        var last = start
        var room = Self.maxIds - TodayPart.allCases.count
        for id in order {
            if TodayPart(rawValue: id) != nil {
                last = id
            } else if room > 0 {
                after[last, default: []].append(id)
                room -= 1
            }
        }
        var out = after[start] ?? []
        for p in parts { out.append(p.rawValue); out += after[p.rawValue] ?? [] }
        return TodaySetting(order: out, hidden: hidden, todoLists: todoLists, todoWork: todoWork)
    }

    /// Move a card to a place among the cards (0 is the first). A place past the end is the last.
    public func moving(_ card: TodayPart, to index: Int) -> TodaySetting {
        guard card != TodayPart.top else { return self }
        var cards = cardOrder.filter { $0 != card }
        cards.insert(card, at: max(0, min(index, cards.count)))
        return withOrder(cards)
    }

    /// The cards moved as a list's `onMove` moves its rows.
    public func moving(fromOffsets source: IndexSet, toOffset destination: Int) -> TodaySetting {
        moving(fromOffsets: source, toOffset: destination, listed: cardOrder)
    }

    /// The cards moved as a list's `onMove` moves its rows, in a list that shows only `listed` (the editor leaves out
    /// Word of the day while its module is off). A card not listed keeps its place right after the card it followed.
    public func moving(fromOffsets source: IndexSet, toOffset destination: Int, listed: [TodayPart]) -> TodaySetting {
        let all = cardOrder
        var cards = all.filter(listed.contains)
        let moved = source.sorted().filter(cards.indices.contains).map { cards[$0] }
        let before = source.filter { $0 < destination }.count
        cards.removeAll { moved.contains($0) }
        cards.insert(contentsOf: moved, at: max(0, min(destination - before, cards.count)))
        for (i, c) in all.enumerated() where !cards.contains(c) {
            cards.insert(c, at: i == 0 ? 0 : (cards.firstIndex(of: all[i - 1]) ?? -1) + 1)
        }
        return withOrder(cards)
    }

    /// Show or hide a part.
    public func showing(_ part: TodayPart, _ shown: Bool) -> TodaySetting {
        var h = hidden.filter { $0 != part.rawValue }
        if !shown, h.count < Self.maxIds { h.append(part.rawValue) }
        return TodaySetting(order: order, hidden: h, todoLists: todoLists, todoWork: todoWork)
    }
}

/// What the To do card shows: every open task, or one space's. Its buttons say All, Personal and Work. The same ids
/// and rules as `TODO_SCOPES` and its functions in packages/shared/src/today.ts, tested with the same cases.
public enum TodoScope: String, CaseIterable, Sendable, Identifiable {
    case all, personal, work

    public var id: String { rawValue }

    /// Where this device keeps the last choice (`@AppStorage` in Today, and `remembered(in:)` here).
    public static let key = "today.todoScope"

    /// The button's words.
    public var label: String {
        switch self {
        case .all: return TodayText.all
        case .personal: return TodayText.personal
        case .work: return TodayText.work
        }
    }

    /// Whether work is set up, by the rule the Tasks screen offers Work by: the hub's work space switch once it has
    /// answered (`GET /space/work`), else (offline, or before the answer) whether any task or Reminders list is in Work.
    public static func workSetUp(workOn: Bool?, anyWorkTask: Bool, anyWorkList: Bool) -> Bool {
        workOn ?? (anyWorkTask || anyWorkList)
    }

    /// What the card shows: while it offers the buttons, the choice last made on this device (All when there is none or
    /// it is one this build does not know); without them, Personal, so work never shows on Today when it is not set up
    /// or was switched off.
    public static func current(remembered: String?, offered: Bool) -> TodoScope {
        guard offered else { return .personal }
        return remembered.flatMap(TodoScope.init(rawValue:)) ?? .all
    }

    /// Whether a task of the space `space` is in the scope.
    public func contains(_ space: Space) -> Bool {
        switch self {
        case .all: return true
        case .personal: return space == .personal
        case .work: return space == .work
        }
    }

    /// The choice last made on this device, or nil when there is none.
    public static func remembered(in defaults: UserDefaults = .standard) -> TodoScope? {
        defaults.string(forKey: key).flatMap(TodoScope.init(rawValue:))
    }

    /// Keep a choice for the next time Today opens on this device.
    public func remember(in defaults: UserDefaults = .standard) {
        defaults.set(rawValue, forKey: Self.key)
    }

    /// What the card says when it has no open task: "No open tasks.", or which space has none.
    public func clear(offered: Bool) -> String {
        guard offered, self != .all else { return TodayText.noOpenTasks }
        return "Nothing to do in \(label)."
    }
}

/// What Theme, Today says, and Today's own lines about it: the same words as the web's page (`TODAY_TEXT` and
/// `TODAY_PART_TEXT` in web/src/views/settings/TodayParts.tsx; web/src/lib/todayParts.test.ts keeps the two the same).
public enum TodayText {
    public static let intro = "Choose which parts Today shows and in what order. Every device follows."
    public static let top = "At the top"
    public static let topNote = "This line stays at the top of Today. It can only be shown or hidden."
    public static let cards = "Cards"
    public static let drag = "Drag a card by its handle to move it."
    public static let wide = "On a wide window the cards fill the columns in this order. Tech sits at the top of the card after it."
    public static let moveUp = "Move up"
    public static let moveDown = "Move down"
    public static let reset = "Reset"
    public static let resetAsk = "Put Today back to every part shown, in the usual order?"
    public static let edit = "Edit Today"
    public static let none = "No cards are shown."
    public static let usual = "Usual order"
    public static let yours = "Your order"
    public static let allShown = "all shown"
    public static let todoLists = "Lists in To do"
    public static let todoListsNote = "Choose which Reminders lists fill the To do card. Every device follows."
    public static let allLists = "All lists"
    public static let chosenLists = "Only these lists"
    public static let noList = "No list"
    public static let noListNote = "Tasks made in Aeneas that are in no Reminders list."
    public static let noListsYet = "No Reminders lists yet. They appear once an iPhone, iPad or Mac syncs Apple Reminders."
    public static let noneChosen = "No lists are chosen for To do."
    public static let work = "Work"
    public static let todoShow = "Show"
    public static let all = "All"
    public static let personal = "Personal"
    public static let todoWork = "Work tasks on Today"
    public static let todoWorkNote = "Shows All, Personal and Work above To do. Off keeps To do to personal tasks."
    public static let noOpenTasks = "No open tasks."

    /// The line beside Lists in To do: "All lists", "None", the one list's name, or how many. A list chosen that the
    /// hub no longer knows still counts. The same as `todoListsSummary` on the web.
    public static func todoListsSummary(_ s: TodaySetting, lists: [SourcesSetting.ReminderList]) -> String {
        guard let chosen = s.todoLists else { return allLists }
        if chosen.isEmpty { return "None" }
        if chosen.count > 1 { return "\(chosen.count) lists" }
        if chosen[0] == ListChoices.noList { return noList }
        return lists.first { ListChoices.contains(chosen, $0) }?.title ?? "1 list"
    }

    /// The lists a chooser offers: those that are on, by account and then by name.
    public static func choosable(_ lists: [SourcesSetting.ReminderList]) -> [SourcesSetting.ReminderList] {
        lists.filter(\.on).sorted {
            let a = accountName($0.account, kind: $0.kind), b = accountName($1.account, kind: $1.kind)
            return a != b ? a.localizedStandardCompare(b) == .orderedAscending : $0.title.localizedStandardCompare($1.title) == .orderedAscending
        }
    }

    /// An Apple account's name in a chooser: its own name, or what kind of account it is.
    public static func accountName(_ account: String, kind: String) -> String {
        if !account.isEmpty { return account }
        switch kind {
        case "icloud": return "iCloud"
        case "exchange": return "Exchange"
        case "local": return "On the device"
        default: return "Other"
        }
    }

    /// A part's name.
    public static func name(_ p: TodayPart) -> String {
        switch p {
        case .now: return "Now and free time"
        case .tech: return "Tech"
        case .needs: return "Needs you"
        case .schedule: return "Schedule"
        case .todo: return "To do"
        case .sofar: return "Today so far"
        case .coming: return "Coming up"
        case .word: return "Word of the day"
        }
    }

    /// The line under a part's name, saying what it holds.
    public static func holds(_ p: TodayPart) -> String {
        switch p {
        case .now: return "The task you started, else what is on now or next, and your free time."
        case .tech: return "One line with the light for your machines, checks and readings. It shows only while something is watched."
        case .needs: return "Reminders that have come due, renewals, follow-ups, medicine not logged, and captures that could not be filed."
        case .schedule: return "Today's plans in time order, free time to schedule, and the people in them."
        case .todo: return "The task you are doing or the next one, then your other open tasks."
        case .sofar: return "Today's numbers, the diary's lines, finished tasks and logs."
        case .coming: return "Tomorrow's plans, and birthdays and other dates in the next two weeks."
        case .word: return "A new word each day, with its meaning, from the kinds of words you chose."
        }
    }

    /// The line under Today in Theme: "Usual order, all shown", "Your order, 2 hidden". Word of the day counts only
    /// while its module is on (`words`), as the editor lists it. The web's `todaySummary`.
    public static func summary(_ s: TodaySetting, words: Bool = true) -> String {
        let n = TodayPart.allCases.filter { $0.isListed(words: words) && s.hidden.contains($0.rawValue) }.count
        let usualOrder = s.cardOrder.filter { $0.isListed(words: words) } == TodayPart.cards.filter { $0.isListed(words: words) }
        return (usualOrder ? usual : yours) + ", " + (n > 0 ? "\(n) hidden" : allShown)
    }
}
