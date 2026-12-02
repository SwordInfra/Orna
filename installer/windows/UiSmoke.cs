namespace Orna;
internal static class UiSmoke
{
    static void Check(bool value,string message){if(!value)throw new Exception(message);}
    static IEnumerable<Control> Descendants(Control root)
    {
        foreach(Control c in root.Controls){yield return c;foreach(var nested in Descendants(c))yield return nested;}
    }
    static Button Button(Form f,string text)=>Descendants(f).OfType<Button>().Single(b=>b.Text==text);
    static void Snapshot(Form form,string name)
    {
        var dir=Environment.GetEnvironmentVariable("ORNA_WINDOWS_UI_ARTIFACTS");
        if(string.IsNullOrWhiteSpace(dir))return;
        Directory.CreateDirectory(dir);
        using var bitmap=new Bitmap(form.Width,form.Height);
        form.DrawToBitmap(bitmap,new Rectangle(Point.Empty,bitmap.Size));
        bitmap.Save(Path.Combine(dir,name+".png"),System.Drawing.Imaging.ImageFormat.Png);
    }
    internal static void Run(string folder)
    {
        var browsers=Browser.All;var initial=new BrowserStatus(Developer.Disabled,Registration.Missing,"Default",true,false,null,false);
        var drag=initial with {Developer=Developer.Enabled};var registered=drag with {Registration=Registration.Installed,Enabled=true};
        var ready=registered with {Version="1.2.3",Verified=true};
        var states=browsers.ToDictionary(b=>b,b=>initial);
        var opened=new List<string>();
        using(var wizard=new SetupWizard(null,browsers,b=>states[b],(b,_)=>opened.Add(b.Id),folder))
        {
            wizard.Show();Application.DoEvents();
            Check(wizard.FinishButton?.Enabled==false,"Open Orna must start disabled");
            Snapshot(wizard,"windows-setup-developer");
            states[browsers[0]]=drag;wizard.RefreshState();Application.DoEvents();
            Check(opened.SequenceEqual(new[]{browsers[0].Id}),"Automatically open browser on drag stage once");
            wizard.RefreshState();Check(opened.Count==1,"Do not reopen browser during polling");
            Check(Descendants(wizard).Any(c=>c.AccessibleName=="Drag Orna extension folder"),"Missing drag source");
            Snapshot(wizard,"windows-setup-drag");
            states[browsers[0]]=registered;wizard.RefreshState();Check(wizard.FinishButton?.Enabled==false,"Registration is not activation");
            states[browsers[0]]=ready;states[browsers[1]]=drag;wizard.RefreshState();
            Check(wizard.Expanded==browsers[1]&&opened.Count==2,"Advance to next selected browser");
            states[browsers[1]]=ready;wizard.RefreshState();Application.DoEvents();
            Check(wizard.Visible&&wizard.FinishButton?.Enabled==true,"Ready wizard must wait for explicit Open Orna");
            Snapshot(wizard,"windows-setup-ready");
            wizard.FinishButton!.PerformClick();Application.DoEvents();
            Check(wizard.DialogResult==DialogResult.OK,"Explicit finish result missing");
        }
        states[browsers[0]]=initial;
        using(var later=new SetupWizard(browsers[0],browsers,b=>states[b],(_,_)=>{},folder)){
            later.Show();Application.DoEvents();Check(later.FinishButton?.Enabled==false,"Preferred unverified browser cannot finish");
            Button(later,"Set up later").PerformClick();Application.DoEvents();Check(later.DialogResult==DialogResult.Retry,"Explicit later result missing");
        }
        using(var dismissed=new SetupWizard(browsers[0],browsers,b=>states[b],(_,_)=>{},folder)){
            dismissed.Show();Application.DoEvents();dismissed.Close();Check(dismissed.DialogResult is not (DialogResult.OK or DialogResult.Retry),"Closing must not launch companion");
        }
        using(var companion=new Window(true,()=>{},smoke:true)){
            companion.Show();Application.DoEvents();
            var labels=Descendants(companion).OfType<Label>().Select(x=>x.Text).ToList();
            Check(labels.IndexOf("Software Update")>=0&&labels.IndexOf("Browsers")>labels.IndexOf("Software Update"),"Companion section order");
            Check(!Button(companion,"Uninstall…").Visible,"Uninstall must be collapsed");
            Snapshot(companion,"windows-companion");
            Button(companion,"▸ Advanced").PerformClick();Application.DoEvents();
            Check(Button(companion,"Uninstall…").Visible,"Uninstall must be inside Advanced");
            Snapshot(companion,"windows-companion-advanced");companion.Close();
        }
        using(var installer=new Window(false,()=>{},smoke:true)){
            installer.Show();Application.DoEvents();Snapshot(installer,"windows-installer");installer.Close();
            Check(!installer.LaunchCompanion,"Closing installer must not launch companion");
        }
    }
}
