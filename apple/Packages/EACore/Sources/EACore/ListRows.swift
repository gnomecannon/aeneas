import Foundation

/// Words for rows of a list: a remembered fact's title made from its key ("weight:current" reads "Current weight"),
/// and a person's circle (initials on a color picked from their name) and the line under their name. The same rules
/// as packages/shared `listRows.ts`; both read the cases in packages/shared/test/list-rows-cases.json.
public enum ListRows {
    /// Key segments that say which one of a thing ("current", "latest"): they read first, "Current weight".
    private static let which: Set<String> = ["current", "latest", "last", "first", "main", "primary", "preferred", "default", "usual", "favorite", "favourite", "previous", "next", "old", "new"]

    /// Short forms a key uses that read better spelled out, or in capitals. Only whole lower case words.
    private static let spelled: [String: String] = ["bp": "blood pressure", "dob": "date of birth", "tz": "time zone", "ip": "IP", "os": "OS", "vpn": "VPN", "url": "URL", "ssh": "SSH", "id": "ID"]

    /// The first segment of a like, dislike or gift idea's key (`PersonFacts.key`): the rest is the value's own words,
    /// which the row shows anyway.
    private static let aboutPerson: [String: String] = ["like": "likes", "dislike": "dislikes", "gift": "gift idea"]

    /// A capture kept as a fact gets a key from its first words ("remember_that_my_dog_is_pepper").
    private static let captureLeads = ["fact ", "remember that ", "remember "]

    /// One key segment as words: `_`, `-`, `.`, `/` and runs of spaces are one space; "favoriteColor" is
    /// "favorite color".
    private static func words(_ seg: Substring) -> String {
        let chars = Array(seg)
        var out = ""
        for (i, c) in chars.enumerated() {
            if c == "_" || c == "-" || c == "." || c == "/" || c.isWhitespace { out.append(" "); continue }
            let prev = i > 0 ? chars[i - 1] : nil, next = i + 1 < chars.count ? chars[i + 1] : nil
            if c.isUppercase, prev?.isLowercase == true, next?.isLowercase == true { out += " " + c.lowercased(); continue }
            out.append(c)
        }
        return out.split(separator: " ").map { spelled[String($0)] ?? String($0) }.joined(separator: " ")
    }

    /// A fact's title from its key, for a row: segments split at `:` read as words joined by ", " ("jamie:likes" reads
    /// "Jamie, likes"); a last segment saying which one moves to the front ("weight:current" reads "Current weight");
    /// a like, dislike or gift idea reads "Likes" (with `person`, "Jamie, likes"), since its key only repeats the
    /// value. The first letter is a capital; the rest keep the key's own case. An empty key reads "Untitled".
    public static func factTitle(_ key: String, person: String? = nil) -> String {
        let parts = key.split(separator: ":", omittingEmptySubsequences: false).map(words).filter { !$0.isEmpty }
        guard let first = parts.first, let last = parts.last else { return "Untitled" }
        let who = (person ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var text: String
        if parts.count >= 2, let about = aboutPerson[first.lowercased()] {
            text = who.isEmpty ? about : "\(who), \(about)"
        } else if parts.count >= 2, which.contains(last.lowercased()) {
            text = "\(last) \(parts.dropLast().joined(separator: ", "))"
        } else if parts.count == 1 {
            text = first
            if let lead = captureLeads.first(where: { text.lowercased().hasPrefix($0) && text.count > $0.count }) { text = String(text.dropFirst(lead.count)) }
        } else {
            text = parts.joined(separator: ", ")
        }
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    /// The circles' fills, as #rrggbb: white initials read on each at 4.5:1 or more, and each stands out from a light
    /// or a dark page.
    public static let avatarColors = ["#2b67c4", "#0f7c86", "#2f7d3a", "#836410", "#a6551a", "#c03a3a", "#a83e8e", "#7a50cc"]

    /// The letters in a person's circle, as Contacts draws them: the first letters of the first and last words of
    /// their name ("Jamie Hill" gives JH), one letter for a one-word name, "?" for none.
    public static func initials(_ name: String) -> String {
        let firsts = name.split(whereSeparator: \.isWhitespace).compactMap { w in w.first { $0.isLetter || $0.isNumber } }
        guard let a = firsts.first, let b = firsts.last else { return "?" }
        return (firsts.count >= 2 ? String(a) + String(b) : String(a)).uppercased()
    }

    /// Which of `avatarColors` is a person's: from their name (FNV-1a over its UTF-16 units, lower case, trimmed), so
    /// the same name has the same color on every device and after every sync.
    public static func colorIndex(_ name: String, count: Int = avatarColors.count) -> Int {
        var h: UInt32 = 0x811c9dc5
        for u in name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().utf16 {
            h ^= UInt32(u)
            h = h &* 0x01000193
        }
        return Int(h % UInt32(count))
    }

    /// The line under a person's name in People: how you know them (their relationship) when that is known, else their
    /// birthday or anniversary when it is 30 days away or less ("Birthday in 5 days", "Anniversary tomorrow"), else
    /// nothing.
    public static func subtitle(_ p: Entity, now: Date = Date(), calendar: Calendar = .current) -> String? {
        let rel = p.str("relationship").trimmingCharacters(in: .whitespacesAndNewlines)
        if !rel.isEmpty { return rel.prefix(1).uppercased() + rel.dropFirst() }
        let soon = TodayExtras.datesSoon([p], now: now, within: 30, calendar: calendar)
            .first { $0.label == "birthday" || $0.label == "anniversary" }
        guard let d = soon else { return nil }
        let when = d.days == 0 ? "today" : d.days == 1 ? "tomorrow" : "in \(d.days) days"
        return "\(d.label == "birthday" ? "Birthday" : "Anniversary") \(when)"
    }
}
