import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// Scope Watch: tells you when a bug bounty program adds a new target to its
// scope, or a new program opens, on HackerOne, Bugcrowd, Intigriti and
// YesWeHack. The first hunter on a new target finds what everyone else
// reports as a duplicate.
//
// It reads the public scope lists in arkadiyt/bounty-targets-data on GitHub
// (updated every 30 minutes), every Model.INTERVAL minutes and never more
// than once every Model.MIN_AGE minutes, about 0.8 MB each time. That one
// HTTPS address is the only one it talks to; Pause checks stops it. No
// account, no token, nothing sent about you.
//
// It stays out of the bar until something new shows up. The work is done by
// check.sh (download and compare) and extract.jq (read the files); what they
// keep is in $XDG_STATE_HOME/io.github.taatzone.scopewatch/.
BarWidget {
  id: root
  moduleName: "io.github.taatzone.scopewatch"

  readonly property string icon: "\u{F0437}"
  readonly property string script: decodeURIComponent(Qt.resolvedUrl("check.sh").toString().replace(/^file:\/\//, ""))
  readonly property var formatLocale: Qt.locale(Commons.I18n.formatLocale)

  // "loading" until the first read, then "ready".
  property string status: "loading"
  property var result: Model.parseOutput("")
  property var prefs: Model.parseSettings("")
  property bool checking: false
  property bool popupOpen: false
  property string expandedKey: ""
  property string copiedKey: ""

  readonly property var shown: Model.groups(result.rows, prefs)
  readonly property var total: Model.totals(shown)
  readonly property bool failed: result.failed.length > 0 && result.ok.length === 0

  visible: shown.length > 0 || popupOpen
  implicitWidth: visible ? button.implicitWidth : 0
  implicitHeight: button.implicitHeight

  //   omarchy-shell io.github.taatzone.scopewatch toggle
  //   omarchy-shell io.github.taatzone.scopewatch check
  //   omarchy-shell io.github.taatzone.scopewatch gotIt
  readonly property bool opened: popupOpen
  function open() { popupOpen = true }
  function close() { popupOpen = false }
  function toggle() { popupOpen = !popupOpen }
  function reload() { root.run("read") }

  Commons.ShellIpc {
    target: "io.github.taatzone.scopewatch"
    function open(): void { root.open() }
    function close(): void { root.close() }
    function toggle(): void { root.toggle() }
    function check(): void { root.run("force") }
    function gotIt(): void { root.gotIt() }
  }

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  function timeText(epoch) {
    if (epoch <= 0) return strings.t("never")
    var d = new Date(epoch * 1000)
    var today = new Date()
    if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString(root.formatLocale, Locale.ShortFormat)
    return d.toLocaleString(root.formatLocale, Locale.ShortFormat)
  }

  // ---- Checking

  Process {
    id: checkProcess
    command: []
    stdout: StdioCollector {
      onStreamFinished: {
        var r = Model.parseOutput(text)
        root.result = r
        root.prefs = r.settings
        root.status = "ready"
        root.checking = false
        if (root.peersStale) {
          root.peersStale = false
          root.broadcast("reload")
        }
        // The first read gave the saved settings: only now may it go online.
        if (root.starting) {
          root.starting = false
          if (!r.settings.paused) root.run("auto")
        }
      }
    }
    onExited: {
      root.checking = false
      if (root.queued !== "") {
        var q = root.queued
        root.queued = ""
        Qt.callLater(function() { root.run(q) })
      }
    }
  }
  property bool peersStale: false
  property bool starting: true
  property string queued: ""

  // mode: "auto" downloads if the last check is old enough, "force" now,
  // "read" only reads what's saved.
  function run(mode) {
    if (checkProcess.running) {
      if (mode !== "read") root.queued = mode
      return
    }
    var m = mode !== "read" && root.prefs.paused ? "read" : mode
    root.checking = m !== "read"
    root.peersStale = m !== "read"
    checkProcess.command = ["timeout", "-k", "5", "300", "bash", root.script, m, String(Model.MIN_AGE * 60)]
    checkProcess.running = true
  }

  Timer {
    interval: Model.INTERVAL * 60000
    repeat: true
    running: !root.prefs.paused && !root.starting
    onTriggered: root.run("auto")
  }

  // Starts with a read only: until the saved settings are in, it can't
  // know whether checks are paused. (check.sh also refuses when paused.)
  Component.onCompleted: run("read")
  onPopupOpenChanged: if (popupOpen) run("read")

  // ---- Settings: written whole, as JSON from Model.settingsJson, passed as
  // an argument and never spliced into the script.

  Process {
    id: saveProcess
    command: []
    onExited: root.broadcast("reload")
  }

  function save(next) {
    root.prefs = next
    saveProcess.command = ["timeout", "-k", "1", "8", "sh", "-c",
      "d=\"${XDG_STATE_HOME:-$HOME/.local/state}/io.github.taatzone.scopewatch\"; " +
      // mktemp makes a new file (O_EXCL, mode 600) with a random name, so a
      // link planted at a known temporary path can't redirect the write.
      "mkdir -p -- \"$d\" && t=$(mktemp -- \"$d/.settings.json.XXXXXXXX\") || exit 1; " +
      "if printf '%s\\n' \"$1\" > \"$t\" && mv -f -T -- \"$t\" \"$d/settings.json\"; then exit 0; fi; rm -f -- \"$t\"; exit 1",
      "sh", Model.settingsJson(next)]
    saveProcess.running = true
  }

  function gotIt() {
    save(Model.gotIt(root.prefs, root.result.rows))
    root.popupOpen = false
  }

  // ---- Copying and opening

  Process { id: copyProcess; command: [] }
  Process { id: openProcess; command: [] }
  Timer { id: copiedTimer; interval: 2000; onTriggered: root.copiedKey = "" }

  function copyTargets(g) {
    copyProcess.command = ["wl-copy", "--", Model.targetsText(g)]
    copyProcess.running = true
    root.copiedKey = g.key
    copiedTimer.restart()
  }

  function openProgram(g) {
    var url = Model.safeUrl(g.platform, g.url)
    if (url === "") return
    openProcess.command = ["xdg-open", url]
    openProcess.running = true
    root.popupOpen = false
  }

  // ---- Bar

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    active: root.total.newPrograms > 0 || root.total.followed > 0
    text: root.icon + (root.shown.length > 0 ? " " + Commons.I18n.formatNumber(root.shown.length) : "")
    tooltipText: root.shown.length === 0 ? strings.t("title")
      : strings.tn("tooltip.programs", root.total.programs).arg(Commons.I18n.formatNumber(root.total.programs)) + " · " +
        strings.tn("tooltip.targets", root.total.targets).arg(Commons.I18n.formatNumber(root.total.targets))
    onPressed: function(mouseButton) { root.popupOpen = !root.popupOpen }
  }

  // ---- Card

  component Label: Text {
    textFormat: Text.PlainText
    color: Commons.Color.popups.text
    font.family: Style.font.family
    font.pixelSize: Style.font.body
    wrapMode: Text.Wrap
  }

  component Caption: Label {
    color: Commons.Color.muted
    font.pixelSize: Style.font.caption
  }

  component Divider: Rectangle {
    width: parent ? parent.width : 0
    height: 1
    color: Qt.rgba(Commons.Color.popups.text.r, Commons.Color.popups.text.g, Commons.Color.popups.text.b, 0.12)
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(420))
    contentHeight: popup.fittedContentHeight(column.implicitHeight, Style.space(640))

    Flickable {
      id: flick
      anchors.fill: parent
      contentWidth: width
      contentHeight: column.implicitHeight
      interactive: contentHeight > height
      clip: true
      boundsBehavior: Flickable.StopAtBounds

      Column {
        id: column
        width: flick.width
        spacing: Style.space(10)

        Label {
          width: parent.width
          text: strings.t("title")
          font.pixelSize: Style.font.subtitle
          font.bold: true
        }

        Label {
          width: parent.width
          color: root.failed ? Commons.Color.urgent
            : root.total.newPrograms > 0 ? Commons.Color.warning
            : root.shown.length > 0 ? Commons.Color.accent : Commons.Color.muted
          text: root.status === "loading" ? strings.t("loading")
            : root.failed && root.result.last === 0 ? strings.t("error.first")
            : root.shown.length === 0 && root.result.known === 0 ? strings.t("empty")
            : root.shown.length === 0 ? strings.tn("quiet", root.result.known).arg(Commons.I18n.formatNumber(root.result.known))
            : root.total.newPrograms > 0
              ? strings.tn("summary.newPrograms", root.total.newPrograms).arg(Commons.I18n.formatNumber(root.total.newPrograms)) + " " +
                strings.tn("summary.targets", root.total.targets).arg(Commons.I18n.formatNumber(root.total.targets))
            : strings.tn("summary.programs", root.total.programs).arg(Commons.I18n.formatNumber(root.total.programs)) + " " +
              strings.tn("summary.targets", root.total.targets).arg(Commons.I18n.formatNumber(root.total.targets))
        }

        Caption {
          visible: root.result.failed.length > 0 && !root.failed
          width: parent.width
          color: Commons.Color.warning
          text: strings.t("error.some").arg(root.result.failed.map(function(p) { return Model.NAMES[p] }).join(", "))
        }

        Repeater {
          model: root.shown
          delegate: Column {
            id: entry
            required property var modelData
            required property int index
            readonly property bool expanded: root.expandedKey === modelData.key || (root.expandedKey === "" && index === 0)
            readonly property int more: modelData.targets.length - Model.SHOW_TARGETS
            width: column.width
            spacing: Style.space(4)

            Divider {}

            Item {
              width: parent.width
              implicitHeight: headerCol.implicitHeight
              Column {
                id: headerCol
                width: parent.width
                spacing: Style.space(1)
                Item {
                  width: parent.width
                  implicitHeight: Math.max(entryName.implicitHeight, entryCount.implicitHeight)
                  Label {
                    id: entryName
                    anchors.left: parent.left
                    width: parent.width - entryCount.implicitWidth - Style.space(10)
                    font.bold: true
                    maximumLineCount: 2
                    elide: Text.ElideRight
                    text: (entry.expanded ? "▾ " : "▸ ") + (entry.modelData.followed ? "★ " : "") + entry.modelData.name
                  }
                  Label {
                    id: entryCount
                    anchors.right: parent.right
                    wrapMode: Text.NoWrap
                    font.bold: true
                    color: entry.modelData.newProgram ? Commons.Color.warning : Commons.Color.accent
                    text: "+" + Commons.I18n.formatNumber(entry.modelData.targets.length)
                  }
                }
                Caption {
                  width: parent.width
                  text: [Model.NAMES[entry.modelData.platform],
                    entry.modelData.newProgram ? strings.t("tag.newProgram") : strings.t("tag.newTargets"),
                    entry.modelData.paid ? strings.t("tag.paid") : strings.t("tag.unpaid"),
                    root.timeText(entry.modelData.when)].join(" · ")
                }
              }
              MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: root.expandedKey = entry.expanded ? "-" : entry.modelData.key
              }
            }

            Column {
              visible: entry.expanded
              width: parent.width
              spacing: Style.space(6)

              Column {
                width: parent.width
                spacing: Style.space(1)
                Repeater {
                  model: entry.modelData.targets.slice(0, Model.SHOW_TARGETS)
                  delegate: Item {
                    required property var modelData
                    width: entry.width
                    implicitHeight: Math.max(targetText.implicitHeight, targetType.implicitHeight)
                    Label {
                      id: targetText
                      anchors.left: parent.left
                      width: parent.width - targetType.implicitWidth - Style.space(8)
                      font.pixelSize: Style.font.bodySmall
                      wrapMode: Text.WrapAnywhere
                      maximumLineCount: 3
                      elide: Text.ElideRight
                      text: modelData.target
                    }
                    Caption {
                      id: targetType
                      anchors.right: parent.right
                      wrapMode: Text.NoWrap
                      text: modelData.type
                    }
                  }
                }
                Caption {
                  visible: entry.more > 0
                  width: parent.width
                  text: strings.tn("more", entry.more).arg(Commons.I18n.formatNumber(entry.more))
                }
              }

              Flow {
                width: parent.width
                spacing: Style.space(6)
                Button {
                  text: root.copiedKey === entry.modelData.key ? strings.t("copied")
                    : strings.tn("copy", entry.modelData.targets.length).arg(Commons.I18n.formatNumber(entry.modelData.targets.length))
                  bordered: true
                  fontSize: Style.font.caption
                  onClicked: root.copyTargets(entry.modelData)
                }
                Button {
                  visible: entry.modelData.url !== ""
                  text: strings.t("openProgram")
                  bordered: true
                  fontSize: Style.font.caption
                  onClicked: root.openProgram(entry.modelData)
                }
                Button {
                  visible: entry.modelData.url !== ""
                  text: entry.modelData.followed ? strings.t("unfollow") : strings.t("follow")
                  bordered: true
                  fontSize: Style.font.caption
                  onClicked: root.save(Model.setFollow(root.prefs, entry.modelData.key, !entry.modelData.followed))
                }
                Button {
                  visible: entry.modelData.url !== ""
                  text: strings.t("dismiss")
                  bordered: true
                  fontSize: Style.font.caption
                  onClicked: root.save(Model.dismiss(root.prefs, entry.modelData))
                }
              }
            }
          }
        }

        Divider {}

        Flow {
          width: parent.width
          spacing: Style.space(6)
          Button {
            text: strings.t("filter.paid")
            selected: root.prefs.paidOnly
            bordered: true
            fontSize: Style.font.caption
            onClicked: root.save(Model.setFlag(root.prefs, "paidOnly", !root.prefs.paidOnly))
          }
          Button {
            text: strings.t("filter.followed")
            selected: root.prefs.followOnly
            bordered: true
            fontSize: Style.font.caption
            onClicked: root.save(Model.setFlag(root.prefs, "followOnly", !root.prefs.followOnly))
          }
          Button {
            text: root.prefs.paused ? strings.t("resume") : strings.t("pause")
            selected: root.prefs.paused
            bordered: true
            fontSize: Style.font.caption
            onClicked: {
              var resuming = root.prefs.paused
              root.save(Model.setFlag(root.prefs, "paused", !root.prefs.paused))
              if (resuming) root.run("auto")
            }
          }
        }

        Row {
          width: parent.width
          spacing: Style.space(10)
          Button {
            id: gotItButton
            visible: root.shown.length > 0
            text: strings.t("gotIt")
            bordered: true
            onClicked: root.gotIt()
          }
          Button {
            id: checkButton
            visible: !root.prefs.paused
            text: root.checking ? strings.t("checking") : strings.t("checkNow")
            bordered: true
            onClicked: root.run("force")
          }
        }

        Caption {
          width: parent.width
          text: (root.prefs.paused ? strings.t("footer.paused")
              : strings.tn("footer", Model.INTERVAL / 60).arg(Commons.I18n.formatNumber(Model.INTERVAL / 60))) +
            " " + strings.t("footer.last").arg(root.timeText(root.result.last))
        }
      }
    }
  }
}
