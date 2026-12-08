import AppIntents
import WidgetKit
import EACore

// The Today widget's own settings (CONTRACT.md, Home and Lock Screen widgets): hold the widget, choose Edit Widget.
// Each widget placed keeps its own, so a large one and a medium one under it can split the parts between them.

/// When a part shows: always, only while the device is unlocked, or never.
enum WidgetPartChoice: String, AppEnum {
    case always, unlocked, off

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Show"
    static let caseDisplayRepresentations: [WidgetPartChoice: DisplayRepresentation] = [
        .always: "Always",
        .unlocked: "Only when unlocked",
        .off: "Off",
    ]

    var show: WidgetPartShow { WidgetPartShow(rawValue: rawValue) ?? .always }
}

struct TodayWidgetIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Today"
    static let description = IntentDescription("Choose what this widget shows. A part set to Only when unlocked shows a count instead of its words while the device is locked: on the Lock Screen, in StandBy and in Today View.")

    #if os(iOS)
    @Parameter(title: "Weather", default: .always) var weather: WidgetPartChoice
    #endif
    @Parameter(title: "Next", default: .unlocked) var next: WidgetPartChoice
    @Parameter(title: "Today's events", default: .unlocked) var events: WidgetPartChoice
    @Parameter(title: "To do", default: .unlocked) var todo: WidgetPartChoice
    @Parameter(title: "Tech", default: .unlocked) var tech: WidgetPartChoice
    @Parameter(title: "Word of the day", default: .always) var word: WidgetPartChoice
    @Parameter(title: "Capture and Ask", description: "On the large and extra large widgets.", default: true) var buttons: Bool

    init() {}

    var options: TodayWidgetOptions {
        #if os(iOS)
        let weather = self.weather.show
        #else
        let weather = WidgetPartShow.off
        #endif
        return TodayWidgetOptions(weather: weather, next: next.show, events: events.show, todo: todo.show, tech: tech.show,
                                  word: word.show, buttons: buttons)
    }
}
