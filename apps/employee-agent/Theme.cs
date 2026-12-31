using System.Windows;
using System.Windows.Media;
using Microsoft.Win32;

namespace Workstream.Agent;

/// <summary>The OperionOS and AttendGuard colours: charcoal, forest, crimson, purple, white. Every colour lives here, once per theme.</summary>
internal static class Theme {
    static readonly Dictionary<string, (string Light, string Dark)> Colours = new() {
        ["Page"] = ("#FFFFFF", "#06110C"), ["Card"] = ("#FFFFFF", "#171717"), ["Soft"] = ("#E8F1ED", "#163728"), ["Hover"] = ("#F3F8F5", "#12241B"),
        ["Line"] = ("#06110C", "#137247"), ["Rule"] = ("#CFE2D9", "#15452F"), ["Text"] = ("#171717", "#FFFFFF"), ["Muted"] = ("#3F5C4E", "#B3CDC0"),
        ["Link"] = ("#744CAF", "#D3B5FF"), ["Charcoal"] = ("#171717", "#171717"), ["Green"] = ("#137247", "#137247"), ["Crimson"] = ("#A31C1B", "#A31C1B"), ["Purple"] = ("#A66BFF", "#A66BFF"),
        ["SidePurple"] = ("#563E86", "#CEAEFF"), ["SideCrimson"] = ("#551714", "#CC8282"), ["SidePlain"] = ("#06110C", "#137247"), ["LogoDisc"] = ("#06110C", "#171717"),
    };
    public static void Apply(Application app) {
        app.Resources["Inter"] = new FontFamily(new Uri("pack://application:,,,/"), "./Assets/#Inter, Segoe UI");
        app.Resources["Serif"] = new FontFamily(new Uri("pack://application:,,,/"), "./Assets/#Playfair Display, Georgia");
        Set(app);
        SystemEvents.UserPreferenceChanged += (_, e) => { if (e.Category == UserPreferenceCategory.General) app.Dispatcher.BeginInvoke(() => Set(app)); };
        app.Resources.MergedDictionaries.Add(new ResourceDictionary { Source = new Uri("pack://application:,,,/Styles.xaml") });
    }
    static void Set(Application app) {
        var dark = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1) is 0;
        foreach (var (name, (light, night)) in Colours) {
            var brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(dark ? night : light));
            brush.Freeze();
            app.Resources[name] = brush;
        }
    }
}
