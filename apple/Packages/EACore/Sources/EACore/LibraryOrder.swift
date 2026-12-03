import Foundation

/// The order of the Library's areas (Plan, Notes, People...): one setting for every device, `library_order` in the feel
/// setting (CONTRACT.md, Feel). The same rules as packages/shared `library.ts`; both sides read the cases in
/// packages/shared/test/library-order-cases.json, so every device puts the areas in the same order.
public enum LibraryOrder {
    /// Every area, by id, in the order the Library has by default. Each app names them (`Section.areas` on Apple).
    public static let areas = ["plan", "notes", "people", "media", "body_home", "life_admin", "making", "tech"]
    /// How many ids the setting may hold: room for areas a newer app may add.
    public static let maxCount = 40

    /// An area id as the setting takes it: a letter, then letters, digits, `_` or `-`, 40 at most. It need not be one
    /// this build knows.
    public static func isId(_ s: String) -> Bool {
        guard let first = s.unicodeScalars.first, s.unicodeScalars.count <= 40, isLetter(first) else { return false }
        return s.unicodeScalars.allSatisfy { isLetter($0) || ("0"..."9").contains($0) || $0 == "_" || $0 == "-" }
    }

    private static func isLetter(_ c: Unicode.Scalar) -> Bool { ("a"..."z").contains(c) || ("A"..."Z").contains(c) }

    /// Whether a list keeps the rules: at most 40 area ids, each named once. An id this build does not know is kept: a
    /// newer app may have put it there.
    public static func isValid(_ list: [String]) -> Bool {
        list.count <= maxCount && list.allSatisfy(isId) && Set(list).count == list.count
    }

    /// The setting from any JSON value, or nil when it breaks a rule.
    public static func read(_ v: JSONValue?) -> [String]? {
        guard case .array(let items)? = v else { return nil }
        var out: [String] = []
        for item in items {
            guard case .string(let s) = item else { return nil }
            out.append(s)
        }
        return isValid(out) ? out : nil
    }

    /// The areas in the order to draw them: the ones the setting names, in its order, then every area it leaves out (one
    /// added after the order was saved) in its default order. Ids this build does not know are skipped.
    public static func order(_ saved: [String]?, known: [String] = areas) -> [String] {
        var named: [String] = []
        for id in saved ?? [] where known.contains(id) && !named.contains(id) { named.append(id) }
        return named + known.filter { !named.contains($0) }
    }

    /// Whether the setting draws the areas in their default order.
    public static func isDefault(_ saved: [String]?, known: [String] = areas) -> Bool { order(saved, known: known) == known }

    /// The setting after a drag: `id` takes the place of `target`, and the areas between move over one (dragged down, it
    /// lands after the target; dragged up, before it). Every known area is named in the result, and an id this build
    /// does not know keeps its place, so a newer app's area is not lost. An id or target the order does not hold changes
    /// nothing.
    public static func moved(_ saved: [String]?, id: String, onto target: String, known: [String] = areas) -> [String] {
        var kept: [String] = []
        for x in saved ?? [] where isId(x) && !kept.contains(x) { kept.append(x) }
        var full = kept + known.filter { !kept.contains($0) }
        if let from = full.firstIndex(of: id), let to = full.firstIndex(of: target), from != to {
            full.insert(full.remove(at: from), at: to)
        }
        // Past the limit (a setting full of a newer app's areas) the unknown ones at the end go first, so it still fits.
        var i = full.count - 1
        while full.count > maxCount, i >= 0 {
            if !known.contains(full[i]) { full.remove(at: i) }
            i -= 1
        }
        return full
    }

    /// The area Move up (`delta` -1) or Move down (+1) passes: the one before or after `id` among the areas shown, or nil
    /// at either end. An area with nothing shown on this device is skipped, so each move changes what you see.
    public static func neighbor(_ shown: [String], of id: String, delta: Int) -> String? {
        guard let at = shown.firstIndex(of: id), shown.indices.contains(at + delta) else { return nil }
        return shown[at + delta]
    }
}
