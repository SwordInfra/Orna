using System.Diagnostics;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Reflection;

namespace Orna;
// Same approved bitmap, Sword/Lab casing, continuous wordmark and gradient as
// the macOS companion. No substitute icon or separate spaced text labels.
internal sealed class StudioWordmark : Control
{
    readonly Image mark;
    internal StudioWordmark()
    {
        using var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("SwordLabIcon")!;
        using var bitmap=Image.FromStream(stream);mark=new Bitmap(bitmap);
        SetStyle(ControlStyles.AllPaintingInWmPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.UserPaint,true);
        AccessibleName="SwordLab";AccessibleRole=AccessibleRole.Link;Cursor=Cursors.Hand;TabStop=true;
    }
    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);var g=e.Graphics;
        g.SmoothingMode=SmoothingMode.AntiAlias;g.InterpolationMode=InterpolationMode.HighQualityBicubic;
        g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
        float scale=DeviceDpi/96f;
        using var font=new Font("Segoe UI",18*scale,FontStyle.Bold,GraphicsUnit.Pixel);
        using var format=(StringFormat)StringFormat.GenericTypographic.Clone();
        format.FormatFlags|=StringFormatFlags.MeasureTrailingSpaces;
        float sw=g.MeasureString("Sword",font,new SizeF(200*scale,100*scale),format).Width;
        float lw=g.MeasureString("Lab",font,new SizeF(200*scale,100*scale),format).Width;
        float icon=24*scale, gap=5*scale;
        float x=(Width-icon-gap-sw-lw)/2,y=(Height-icon)/2;
        g.DrawImage(mark,new RectangleF(x,y,icon,icon));x+=icon+gap;
        var dark=BackColor.GetBrightness()<0.45;
        using var gradient=new LinearGradientBrush(new RectangleF(x,y,Math.Max(1,sw),icon),dark?Color.FromArgb(217,187,246):Color.FromArgb(117,65,187),dark?Color.FromArgb(168,118,220):Color.FromArgb(71,33,146),45f);
        using var ink=new SolidBrush(dark?Color.FromArgb(248,243,253):Color.FromArgb(48,36,63));
        float ty=(Height-font.GetHeight(g))/2;
        g.DrawString("Sword",font,gradient,new PointF(x,ty),format);
        g.DrawString("Lab",font,ink,new PointF(x+sw,ty),format);
        if(Focused)ControlPaint.DrawFocusRectangle(g,ClientRectangle);
    }
    void Visit(){try{Process.Start(new ProcessStartInfo("https://swordlab.dev/"){UseShellExecute=true});}catch{}}
    protected override void OnClick(EventArgs e){base.OnClick(e);Visit();}
    protected override void OnKeyDown(KeyEventArgs e){base.OnKeyDown(e);if(e.KeyCode is Keys.Enter or Keys.Space){Visit();e.Handled=true;}}
    protected override void Dispose(bool disposing){if(disposing)mark.Dispose();base.Dispose(disposing);}
}
