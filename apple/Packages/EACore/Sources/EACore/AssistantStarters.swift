import Foundation

/// A question offered in a new, empty chat, as the ChatGPT and Claude apps do, so a first message is one tap away.
/// Each is answered by the assistant's own tools (get_today, the task list, the diary), the same on every device as
/// the web app's `ASSISTANT_STARTERS`.
public struct AssistantStarter: Identifiable, Equatable, Sendable {
    public var label: String
    /// What goes in the message.
    public var prompt: String
    /// Sent at once, or put in the box for the person to finish (Add a task needs the task).
    public var sends: Bool
    /// The SF Symbol shown beside it.
    public var symbol: String
    public var id: String { label }

    public static let all: [AssistantStarter] = [
        AssistantStarter(label: "What's on today?", prompt: "What's on today?", sends: true, symbol: "calendar"),
        AssistantStarter(label: "What should I do next?", prompt: "What should I do next?", sends: true, symbol: "arrow.forward.circle"),
        AssistantStarter(label: "Add a task", prompt: "Add a task: ", sends: false, symbol: "checklist"),
        AssistantStarter(label: "What did I capture this week?", prompt: "What did I capture this week?", sends: true, symbol: "tray"),
    ]

    /// The line above the suggestions in an empty chat.
    public static let intro = "Ask anything. It can check and change your data."
}
