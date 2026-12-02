import SwiftUI
import EACore

/// Facts by category (edit, delete) and rules (toggle, edit). A search narrows both; a category folds by its heading,
/// and the folded ones are remembered on this device.
struct MemoryView: View {
    @EnvironmentObject var engine: SyncEngine
    @State private var editingFact: Entity?
    @State private var editingRule: Entity?
    @State private var newFact = false
    @State private var newRule = false
    @State private var query = ""
    /// The chevron's column, 12 points at the default text size, grows with the chevron: held at 12, the chevron ran
    /// into the category's name at the largest text sizes.
    @ScaledMetric(relativeTo: .caption) private var chevronWidth: CGFloat = 12
    @AppStorage("memory.folded") private var foldedRaw = ""

    private var searching: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }
    private var folded: Set<String> { Set(foldedRaw.split(separator: ",").map(String.init)) }

    private func toggle(_ c: FactCategory) {
        var f = folded
        if f.contains(c.rawValue) { f.remove(c.rawValue) } else { f.insert(c.rawValue) }
        foldedRaw = f.sorted().joined(separator: ",")
    }

    /// Every word typed is in one of the fields (case blind): "dog name" finds dog:name Pepper.
    private func matches(_ fields: String...) -> Bool {
        let hay = fields.joined(separator: " ").lowercased()
        return query.lowercased().split(whereSeparator: \.isWhitespace).allSatisfy { hay.contains($0) }
    }

    private var factsByCategory: [(FactCategory, [Entity])] {
        FactCategory.allCases.compactMap { c in
            // By the title shown, which is searched too: "current weight" finds weight:current.
            let f = engine.facts.filter { $0.str("category") == c.rawValue }
                .map { (fact: $0, title: ListRows.factTitle($0.str("key"), person: about($0))) }
                .filter { matches(c.rawValue, $0.fact.str("key"), $0.title, $0.fact.str("value")) }
                .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
                .map(\.fact)
            return f.isEmpty ? nil : (c, f)
        }
    }

    private var shownRules: [Entity] {
        engine.rules.filter { matches($0.str("text"), $0.str("pattern")) }.sorted { $0.str("text") < $1.str("text") }
    }

    var body: some View {
        // The facts are swiped to delete them, so the cards are for the Mac only (WideReader).
        WideReader(macOnly: true) { wide in
            if wide { cards } else { list }
        }
        .navigationTitle("Memory")
        .searchable(text: $query, prompt: "Search facts and rules")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu { Button("New fact") { newFact = true }; Button("New rule") { newRule = true } } label: { Label("New", systemImage: "plus") }
            }
        }
        .sheet(item: $editingFact) { FactEditView(fact: $0) }
        .sheet(isPresented: $newFact) { FactEditView(fact: nil) }
        .sheet(item: $editingRule) { RuleEditView(rule: $0) }
        .sheet(isPresented: $newRule) { RuleEditView(rule: nil) }
        .refreshable { await engine.sync() }
    }
}

extension MemoryView {
    private var nothingFound: some View {
        Text("Nothing in memory matches \u{201C}\(query)\u{201D}.").foregroundStyle(.secondary)
    }

    /// No facts at all: what fills this, since a blank page said nothing.
    private var noFacts: some View {
        EmptyState(text: "No facts yet", symbol: "brain", help: "Tell the assistant about yourself and what it learns shows here.", fill: false)
    }

    /// No rules: what one is, since "No rules" alone said nothing.
    private var noRules: some View {
        EmptyState(text: "No rules", symbol: "list.bullet.rectangle", help: "A rule is something the assistant always follows. Tap + to add one.", fill: false)
    }

    /// Who a like, dislike or gift idea is about, for its title: the person it is linked to by their first name, else
    /// the name it was kept with.
    private func about(_ f: Entity) -> String? {
        if let id = f.string("person_id"), let p = engine.get(id), !p.isDeleted {
            return p.str("given_name").isEmpty ? p.str("name") : p.str("given_name")
        }
        return f.string("person")
    }

    /// One fact's words: its title made from its key ("Current weight", not weight:current; the key itself is in Edit),
    /// a lock when it is private, how sure the hub is, and what it says.
    private func factWords(_ f: Entity) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(ListRows.factTitle(f.str("key"), person: about(f))).font(.subheadline.weight(.semibold))
                if f.bool("private") == true { Image(systemName: "lock").font(.caption) }
                Spacer()
                if let c = f.number("confidence") { Text(String(format: "%.0f%%", c * 100)).font(.caption).foregroundStyle(.secondary) }
            }
            Text(StyleGuard.dashes(f.str("value"))).font(.body)
        }
    }

    /// A fact as a list row or, on a wide Mac window, as a card: a click edits it, the right-click menu edits or
    /// deletes it. (The swipe to delete is the list row's own, added there.)
    private func fact(_ f: Entity, card: Bool) -> some View {
        factWords(f)
            .gridCard(if: card)
            .contentShape(Rectangle())
            .onTapGesture { editingFact = f }
            .contextMenu {
                Button("Edit") { editingFact = f }
                Button("Delete", role: .destructive) { Task { await engine.softDelete(f.id) } }
            }
    }

    /// The heading of one category: its name and how many facts, and a click folds or opens it.
    private func heading(_ cat: FactCategory, count: Int, open: Bool) -> some View {
        Button { toggle(cat) } label: {
            HStack(spacing: 6) {
                Image(systemName: open ? "chevron.down" : "chevron.right").font(.caption.weight(.semibold)).frame(width: chevronWidth)
                Text(cat.label).font(.headline)
                Text("\(count)").font(.subheadline).foregroundStyle(.secondary)
                Spacer()
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(searching)
        .accessibilityLabel("\(cat.label), \(count) facts, \(open ? "open" : "folded")")
    }

    /// A rule as a list row or a card: its switch, what it says and how it is enforced.
    private func rule(_ r: Entity, card: Bool) -> some View {
        HStack(spacing: 12) {
            Toggle("", isOn: Binding(get: { r.bool("active") ?? true }, set: { v in Task { _ = await engine.update(r.id, fields: ["active": .bool(v)]) } })).labelsHidden()
            VStack(alignment: .leading, spacing: 3) {
                Text(StyleGuard.dashes(r.str("text"))).font(.body)
                HStack(spacing: 8) {
                    Text(r.str("enforce"))
                    if let p = r.string("pattern"), !p.isEmpty { Text("/\(p)/\(r.str("flags", "g"))").font(.caption.monospaced()) }
                }
                .font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
        }
        .gridCard(if: card)
        .contentShape(Rectangle())
        .onTapGesture { editingRule = r }
        .contextMenu {
            Button("Edit") { editingRule = r }
            Button("Delete", role: .destructive) { Task { await engine.softDelete(r.id) } }
        }
    }

    private var list: some View {
        List {
            if searching && factsByCategory.isEmpty && shownRules.isEmpty { nothingFound }
            if !searching && engine.facts.isEmpty { noFacts.listRowSeparator(.hidden) }
            ForEach(factsByCategory, id: \.0) { cat, facts in
                // A search shows every category it finds something in, folded or not.
                let open = searching || !folded.contains(cat.rawValue)
                SwiftUI.Section(isExpanded: Binding(get: { open }, set: { _ in if !searching { toggle(cat) } })) {
                    ForEach(facts) { f in
                        fact(f, card: false)
                            .swipeActions { Button("Delete", role: .destructive) { Task { await engine.softDelete(f.id) } } }
                    }
                } header: {
                    heading(cat, count: facts.count, open: open).pinnedHeader()
                }
            }
            if !searching || !shownRules.isEmpty {
            SwiftUI.Section(header: Text("Rules").font(.headline).pinnedHeader()) {
                ForEach(shownRules) { r in rule(r, card: false) }
                if engine.rules.isEmpty { noRules.listRowSeparator(.hidden) }
            }
            }
        }
        .listStyle(.plain)
    }

    /// A wide Mac window: each category one under the other with its heading as before, its facts as cards, as many
    /// across as fit, in the list's order; then the rules the same way. A folded category shows its heading only.
    private var cards: some View {
        WidePage {
            if searching && factsByCategory.isEmpty && shownRules.isEmpty { nothingFound }
            if !searching && engine.facts.isEmpty { noFacts }
            ForEach(factsByCategory, id: \.0) { cat, facts in
                let open = searching || !folded.contains(cat.rawValue)
                WideSection {
                    heading(cat, count: facts.count, open: open)
                } content: {
                    if open {
                        CardGrid { ForEach(facts) { f in fact(f, card: true) } }
                    }
                }
            }
            if !searching || !shownRules.isEmpty {
                WideSection("Rules") {
                    CardGrid { ForEach(shownRules) { r in rule(r, card: true) } }
                    if engine.rules.isEmpty { noRules }
                }
            }
        }
    }
}

struct FactEditView: View {
    @EnvironmentObject var engine: SyncEngine
    @Environment(\.dismiss) private var dismiss
    var fact: Entity?
    @State private var category: FactCategory = .preference
    @State private var key = ""
    @State private var value = ""
    @State private var source = "user"
    @State private var confidence = 1.0
    @State private var isPrivate = false

    var body: some View {
        NavigationStack {
            Form {
                Picker("Category", selection: $category) { ForEach(FactCategory.allCases, id: \.self) { Text($0.label).tag($0) } }
                TextField("Key (e.g. dog:name)", text: $key)
                TextField("Value", text: $value, axis: .vertical).lineLimit(2...8)
                TextField("Source", text: $source)
                Slider(value: $confidence, in: 0...1, step: 0.05) { Text("Confidence \(Int(confidence * 100))%") }
                Toggle("Private (never sent to a cloud model)", isOn: $isPrivate)
                if let f = fact { SwiftUI.Section { Button("Delete", role: .destructive) { Task { await engine.softDelete(f.id) }; dismiss() } } }
            }
            .navigationTitle(fact == nil ? "New fact" : "Edit fact")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { save() }.disabled(key.isEmpty || value.isEmpty) }
            }
            .onAppear {
                guard let f = fact?.decoded(FactFields.self) else { return }
                category = f.category; key = f.key; value = f.value; source = f.source ?? "user"; confidence = f.confidence ?? 1; isPrivate = f.private ?? false
            }
        }
        #if os(macOS)
        .frame(minWidth: 480, minHeight: 420)
        #endif
    }

    private func save() {
        let fields: [String: JSONValue] = ["category": .string(category.rawValue), "key": .string(key), "value": .string(value), "source": .string(source), "confidence": .number(confidence), "private": .bool(isPrivate)]
        Task {
            if let f = fact { _ = await engine.update(f.id, fields: fields) } else { _ = await engine.create(kind: .fact, fields: fields) }
        }
        dismiss()
    }
}

struct RuleEditView: View {
    @EnvironmentObject var engine: SyncEngine
    @Environment(\.dismiss) private var dismiss
    var rule: Entity?
    @State private var text = ""
    @State private var enforce: RuleEnforce = .both
    @State private var pattern = ""
    @State private var flags = "g"
    @State private var replacement = ""
    @State private var active = true

    var body: some View {
        NavigationStack {
            Form {
                TextField("Rule text", text: $text, axis: .vertical).lineLimit(2...6)
                Picker("Enforce", selection: $enforce) { ForEach(RuleEnforce.allCases, id: \.self) { Text($0.rawValue).tag($0) } }
                TextField("Pattern (regex source)", text: $pattern).font(.body.monospaced())
                TextField("Flags", text: $flags)
                TextField("Replacement", text: $replacement)
                Toggle("Active", isOn: $active)
                if let r = rule { SwiftUI.Section { Button("Delete", role: .destructive) { Task { await engine.softDelete(r.id) }; dismiss() } } }
            }
            .navigationTitle(rule == nil ? "New rule" : "Edit rule")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { save() }.disabled(text.isEmpty) }
            }
            .onAppear {
                guard let r = rule?.decoded(RuleFields.self) else { return }
                text = r.text; enforce = r.enforce; pattern = r.pattern ?? ""; flags = r.flags ?? "g"; replacement = r.replacement ?? ""; active = r.active ?? true
            }
        }
        #if os(macOS)
        .frame(minWidth: 480, minHeight: 420)
        #endif
    }

    private func save() {
        var fields: [String: JSONValue] = ["text": .string(text), "enforce": .string(enforce.rawValue), "active": .bool(active), "flags": .string(flags)]
        fields["pattern"] = pattern.isEmpty ? .null : .string(pattern)
        fields["replacement"] = replacement.isEmpty ? .null : .string(replacement)
        Task {
            if let r = rule { _ = await engine.update(r.id, fields: fields) } else { _ = await engine.create(kind: .rule, fields: fields) }
        }
        dismiss()
    }
}
