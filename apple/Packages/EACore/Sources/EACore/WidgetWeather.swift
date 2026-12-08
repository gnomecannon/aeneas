import Foundation

/// The weather the Today widget shows (CONTRACT.md, Home and Lock Screen widgets): Apple Weather, the source the phone's
/// own Weather app uses, read by the widget itself on the iPhone and iPad (WeatherKit) for a spot rounded to about a
/// kilometer, and kept in the app group so every Today widget shares one reading. Temperatures are kept in Celsius and
/// shown in the device's own unit.
public struct WidgetWeather: Codable, Equatable, Sendable {
    /// One hour of the forecast.
    public struct Hour: Codable, Equatable, Sendable {
        public var at: Date
        public var celsius: Double
        public var symbol: String
        public init(at: Date, celsius: Double, symbol: String) { self.at = at; self.celsius = celsius; self.symbol = symbol }
    }

    /// When it was read.
    public var at: Date
    /// The SF Symbol for the sky now ("cloud.sun").
    public var symbol: String
    /// The sky now in words ("Mostly Cloudy").
    public var condition: String
    public var celsius: Double
    /// Today's high and low.
    public var highCelsius: Double?
    public var lowCelsius: Double?
    /// Today's chance of rain or snow, 0 to 1.
    public var precipitationChance: Double?
    /// The next hours, so the temperature moves on between readings.
    public var hours: [Hour]
    /// Apple Weather's page of data sources, which the app's Widgets page links to.
    public var legalURL: String?

    public init(at: Date, symbol: String, condition: String, celsius: Double, highCelsius: Double? = nil,
                lowCelsius: Double? = nil, precipitationChance: Double? = nil, hours: [Hour] = [], legalURL: String? = nil) {
        self.at = at; self.symbol = symbol; self.condition = condition; self.celsius = celsius
        self.highCelsius = highCelsius; self.lowCelsius = lowCelsius; self.precipitationChance = precipitationChance
        self.hours = hours; self.legalURL = legalURL
    }

    /// A reading younger than this is used as it is; an older one is read again.
    public static let freshFor: TimeInterval = 30 * 60
    /// A reading older than this is not shown at all: the widget says nothing rather than old weather.
    public static let shownFor: TimeInterval = 3 * 3600
    /// Apple Weather's page of data sources, for when the widget has not read it yet.
    public static let legalFallback = "https://weatherkit.apple.com/legal-attribution.html"

    public func isFresh(now: Date = Date()) -> Bool { now.timeIntervalSince(at) < Self.freshFor && now >= at.addingTimeInterval(-60) }
    public func isShown(now: Date = Date()) -> Bool { now.timeIntervalSince(at) < Self.shownFor }

    /// The weather at `date`: the reading itself in its first hour, then the forecast hour `date` falls in, so the
    /// temperature and sky move on between readings. Nil once it is too old to show.
    public func at(_ date: Date) -> WidgetWeather? {
        guard isShown(now: date) else { return nil }
        var w = self
        if date.timeIntervalSince(at) >= 3600, let h = hours.last(where: { $0.at <= date }), date.timeIntervalSince(h.at) < 3600 {
            w.celsius = h.celsius
            w.symbol = h.symbol
        }
        return w
    }

    /// A temperature in the device's unit with no unit letter: "41°".
    public static func degrees(_ celsius: Double, locale: Locale = .current) -> String {
        // The unit the device's region uses for weather; the formatter itself wrote "5°C" in some regions and "41°" in
        // others.
        let unit = UnitTemperature(forLocale: locale, usage: .weather)
        let v = Measurement(value: celsius, unit: UnitTemperature.celsius).converted(to: unit).value.rounded()
        return "\(Int(v == 0 ? 0 : v))°"
    }

    public func temperature(locale: Locale = .current) -> String { Self.degrees(celsius, locale: locale) }

    /// "H 45° L 33°", or the half there is; empty with neither.
    public func highLow(locale: Locale = .current) -> String {
        [highCelsius.map { "H \(Self.degrees($0, locale: locale))" }, lowCelsius.map { "L \(Self.degrees($0, locale: locale))" }]
            .compactMap { $0 }.joined(separator: " ")
    }

    /// "40% rain" once the chance is 20% or more; nil below.
    public var rainWords: String? {
        guard let p = precipitationChance, p >= 0.2 else { return nil }
        return "\(Int((p * 100 / 10).rounded()) * 10)% rain"
    }

    /// A spot rounded to two decimal places, about a kilometer: all Apple Weather is told.
    public static func rounded(lat: Double, lon: Double) -> (lat: Double, lon: Double) {
        ((lat * 100).rounded() / 100, (lon * 100).rounded() / 100)
    }
}

/// Why the widget has no weather to show.
public enum WidgetWeatherNote: String, Codable, Sendable {
    /// Location was never allowed: the widget asks to turn it on in the app.
    case needsLocation
    /// Location is off for Aeneas, or for widgets.
    case locationOff
    /// Apple Weather did not answer and there is no recent reading.
    case unavailable

    /// The words the widget shows.
    public var words: String {
        switch self {
        case .needsLocation: return "Tap to turn on weather"
        case .locationOff: return "Weather needs location"
        case .unavailable: return "No weather right now"
        }
    }
}
