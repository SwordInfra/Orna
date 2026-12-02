using System.Collections.Specialized;
using System.Diagnostics;

namespace Orna;
internal sealed class SetupWizard : Form
{
    readonly FlowLayoutPanel root;
    readonly Browser[] available;
    readonly HashSet<Browser> selected;
    readonly Dictionary<Browser,BrowserStatus> states=new();
    readonly System.Windows.Forms.Timer timer=new(){Interval=1500};
    Browser? expanded;
    string? autoOpened;
    bool fallback,dragging,rendering;
    readonly Func<Browser,BrowserStatus> inspect;
    readonly Action<Browser,string?> openBrowser;
    readonly string extensionFolder;
    internal Button? FinishButton {get;private set;}
    internal Browser? Expanded => expanded;
    internal SetupWizard(Browser? preferred=null,Browser[]? browsers=null,Func<Browser,BrowserStatus>? inspectState=null,Action<Browser,string?>? open=null,string? folder=null)
    {
        Text="Orna Installer";root=Ui.Scroller(this);ClientSize=new Size(455,690);
        var screen=Screen.FromControl(this).WorkingArea;Height=Math.Min(Height,screen.Height-35);
        TopMost=true;
        available=browsers??Browser.All.Where(b=>b.Executable()!=null).ToArray();
        extensionFolder=folder??Core.Extension;
        inspect=inspectState??(b=>BrowserSetup.Inspect(b,extensionFolder,BrowserSetup.Running(b)));
        openBrowser=open??((b,profile)=>b.Open(profile));
        selected=preferred!=null&&available.Contains(preferred)?[preferred]:new(available);
        expanded=preferred!=null&&available.Contains(preferred)?preferred:available.FirstOrDefault();
        Shown+=(_,_)=>{RefreshState(true);timer.Start();};
        timer.Tick+=(_,_)=>RefreshState();
        FormClosed+=(_,_)=>timer.Dispose();
    }
    internal void RefreshState(bool force=false)
    {
        if(dragging||rendering||IsDisposed)return;
        bool changed=force;
        foreach(var b in available)
        {
            var next=inspect(b);
            if(!states.TryGetValue(b,out var prev)||next!=prev){states[b]=next;changed=true;}
        }
        if(expanded!=null&&states.TryGetValue(expanded,out var active)&&active.Verified)
        {
            var pending=available.FirstOrDefault(b=>selected.Contains(b)&&!states[b].Verified);
            if(pending!=null&&expanded!=pending){expanded=pending;fallback=false;autoOpened=null;changed=true;}
        }
        var dragStep=expanded!=null&&selected.Contains(expanded)&&states[expanded].Stage==1?expanded.Id+":"+states[expanded].Profile:null;
        if(dragStep==null){autoOpened=null;fallback=false;}
        if(changed)Render();
        if(expanded!=null&&selected.Contains(expanded)&&states[expanded].Stage==1)
        {
            var key=expanded.Id+":"+states[expanded].Profile;
            if(autoOpened!=key){autoOpened=key;var area=Screen.FromControl(this).WorkingArea;Location=new Point(area.Left+16,Math.Max(area.Top+8,Top));Open(expanded);}
        }
    }
    void Open(Browser b){try{openBrowser(b,states.TryGetValue(b,out var s)?s.Profile:null);}catch(Exception ex){MessageBox.Show(this,ex.Message,"Orna",MessageBoxButtons.OK,MessageBoxIcon.Warning);}}
    void AddButton(FlowLayoutPanel target,string text,Action click,int width=370,bool primary=false)
    {var b=Ui.Button(text,width,primary);b.Click+=(_,_)=>click();target.Controls.Add(b);}
    void Render()
    {
        rendering=true;
        try{
            var scroll=(Panel)root.Parent!;var position=-scroll.AutoScrollPosition.Y;
            root.SuspendLayout();
            foreach(Control child in root.Controls.Cast<Control>().ToArray()){root.Controls.Remove(child);child.Dispose();}
            bool ready=BrowserSetup.AllReady(selected,states);
            var icon=Ui.Icon("OrnaIcon",48);icon.Margin=new Padding(176,0,0,8);root.Controls.Add(icon);
            root.Controls.Add(Ui.Label(ready?"You're all set!":"Set up your browsers",21,true,400,true));
            root.Controls.Add(Ui.Label(ready?"Your selected browsers are ready to use.":"Select the browsers you want to use with Orna.",10,false,400,true));
            foreach(var b in available)
            {
                var state=states[b];var card=Ui.Card();var row=Ui.Row();
                var check=new CheckBox{Checked=selected.Contains(b),AutoSize=true,Margin=new Padding(0,12,3,0),AccessibleName="Install in "+b.Name};
                check.CheckedChanged+=(_,_)=>{if(rendering)return;if(check.Checked){selected.Add(b);expanded=b;}else{selected.Remove(b);if(expanded==b)expanded=available.FirstOrDefault(x=>selected.Contains(x));}fallback=false;autoOpened=null;RefreshState(true);};
                row.Controls.Add(check);row.Controls.Add(Ui.BrowserIcon(b));
                var info=Ui.Stack(260);info.MinimumSize=new Size(255,0);info.Controls.Add(Ui.Label(b.Name,10,true,250));
                var summary=Ui.Label(state.Verified?(state.Running?"Ready to use":"Ready · Last verified"):selected.Contains(b)?state.Stage+" of 3 steps completed":"Not selected",9,false,250);
                summary.ForeColor=state.Verified?Color.SeaGreen:Ui.Purple;info.Controls.Add(summary);row.Controls.Add(info);
                var expand=Ui.Button(expanded==b?"▴":"▾",38);expand.Enabled=selected.Contains(b);expand.AccessibleName="Expand "+b.Name;expand.Click+=(_,_)=>{expanded=expanded==b?null:b;fallback=false;autoOpened=null;RefreshState(true);};row.Controls.Add(expand);card.Controls.Add(row);
                if(expanded==b&&selected.Contains(b))
                {
                    card.Controls.Add(Ui.Label("Profile: "+state.Profile,9));
                    string[] steps=["Developer mode","Install Orna extension","Verify installation"];
                    for(int i=0;i<3;i++){
                        var line=Ui.Label((i<state.Stage?"✓  ":i==state.Stage?"●  ":"○  ")+steps[i]+(i<state.Stage?"  ·  "+(i==0&&state.Developer!=Developer.Enabled?"Not needed":new[]{"Enabled","Installed","Verified"}[i]):i==state.Stage?"  ·  In progress":"  ·  Pending"),10,i==state.Stage);
                        if(i<state.Stage)line.ForeColor=Color.SeaGreen;card.Controls.Add(line);
                        if(i!=state.Stage)continue;
                        if(i==0){card.Controls.Add(Ui.Label("Open Extensions and enable Developer mode.",9));AddButton(card,"Open Extensions",()=>Open(b),370,true);}
                        else if(i==1)DragGuide(card,b);
                        else{card.Controls.Add(Ui.Label("Waiting for Orna to confirm its running version. Enable or reload Orna in Extensions if needed.",9));AddButton(card,"Open Extensions",()=>Open(b));}
                    }
                }
                root.Controls.Add(card);
            }
            if(available.Length==0)root.Controls.Add(Ui.Label("Install Chrome or Edge first. You can set up Orna later.",10,false,400,true));
            root.Controls.Add(Ui.Label("Setup progress   "+selected.Count(b=>states[b].Verified)+" / "+selected.Count+" browsers"));
            root.Controls.Add(new ProgressBar{Width=400,Height=10,Maximum=Math.Max(1,selected.Count),Value=selected.Count(b=>states[b].Verified)});
            var done=Ui.Button("Open Orna",400,true);FinishButton=done;done.Enabled=ready;done.Click+=(_,_)=>{if(BrowserSetup.AllReady(selected,states)){DialogResult=DialogResult.OK;Close();}};root.Controls.Add(done);
            AddButton(root,"Set up later",()=>{DialogResult=DialogResult.Retry;Close();},400);
            root.ResumeLayout(true);scroll.AutoScrollPosition=new Point(0,Math.Max(0,position));
        }finally{rendering=false;}
    }
    void DragGuide(FlowLayoutPanel card,Browser b)
    {
        var title=Ui.Label("Drag & drop to install",13,true,370,true);title.ForeColor=Ui.Purple;card.Controls.Add(title);
        var row=Ui.Row();
        var source=Ui.Button("📁\nOrna\nDrag this folder",128);source.Height=92;source.ForeColor=Ui.Purple;source.Cursor=Cursors.Hand;source.AccessibleName="Drag Orna extension folder";
        Point start=Point.Empty;
        source.MouseDown+=(_,e)=>{if(e.Button==MouseButtons.Left)start=e.Location;};
        source.MouseMove+=(_,e)=>{
            if(e.Button!=MouseButtons.Left||dragging||Math.Abs(e.X-start.X)+Math.Abs(e.Y-start.Y)<8)return;
            if(!Directory.Exists(extensionFolder))return;
            dragging=true;
            try{
                var data=new DataObject();data.SetFileDropList(new StringCollection{extensionFolder});
                source.DoDragDrop(data,DragDropEffects.Copy);
            }finally{dragging=false;BeginInvoke(new Action(()=>RefreshState()));}
        };
        row.Controls.Add(source);
        var illustration=Ui.Label("→   "+b.Name+"\n     Extensions\n\n     Drop here",10,true,222);illustration.MinimumSize=new Size(215,82);illustration.BorderStyle=BorderStyle.FixedSingle;row.Controls.Add(illustration);card.Controls.Add(row);
        card.Controls.Add(Ui.Label("Drag the folder into the actual browser window.",9,false,370,true));
        AddButton(card,"Open "+b.Name+" Extensions",()=>Open(b),370,true);
        card.Controls.Add(Ui.Label("Waiting for you to drop the folder…",9,false,370,true));
        AddButton(card,(fallback?"▾ ":"▸ ")+"Can't drag? Install using Load unpacked",()=>{fallback=!fallback;Render();});
        if(fallback){
            card.Controls.Add(Ui.Label("In Extensions, click Load unpacked, paste the folder path into the folder chooser and select it.",9));
            var buttons=Ui.Row();AddButton(buttons,"Copy folder path",()=>Clipboard.SetText(extensionFolder),180);AddButton(buttons,"Show in Explorer",()=>Process.Start(new ProcessStartInfo(extensionFolder){UseShellExecute=true}),180);card.Controls.Add(buttons);
        }
    }
}
