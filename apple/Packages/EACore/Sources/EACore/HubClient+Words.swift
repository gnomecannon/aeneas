import Foundation

/// `GET` and `POST /words/today`: today's word, or null. `problem` (from `POST` only) is a sentence to show when there is
/// no word.
public struct WordTodayResponse: Decodable, Sendable, Equatable {
    public var word: Entity?
    public var problem: String?
    public init(word: Entity?, problem: String? = nil) { self.word = word; self.problem = problem }
}

/// `GET` and `PUT /words/settings`: the owner's kinds of words as typed, and the hub's default.
public struct WordSettingsResponse: Codable, Sendable, Equatable {
    public var kinds: String
    public var `default`: String?
    public init(kinds: String, default: String? = nil) { self.kinds = kinds; self.default = `default` }
}

extension HubClient {
    /// Today's word, null while none is made. Never asks the model.
    public func wordToday() async throws -> WordTodayResponse { try await get("words/today", as: WordTodayResponse.self) }

    /// Choose today's word: made now when there is none. It waits for the hub's local model.
    public func chooseWord() async throws -> WordTodayResponse {
        try decode(WordTodayResponse.self, try await send("POST", "words/today"))
    }

    public func wordSettings() async throws -> WordSettingsResponse { try await get("words/settings", as: WordSettingsResponse.self) }

    /// Save the kinds of words. A rule broken is a 400 with a sentence that says which (`HubError.http`'s message).
    public func saveWordSettings(kinds: String) async throws -> WordSettingsResponse {
        try await post("words/settings", ["kinds": kinds], as: WordSettingsResponse.self, method: "PUT")
    }
}
