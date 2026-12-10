use futures_lite::{StreamExt, stream};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap},
    io::{self, Write},
    time::Duration,
};
use zbus::{Connection, MessageStream, connection::Builder, fdo::DBusProxy, zvariant::OwnedValue};

const PREFIX: &str = "org.mpris.MediaPlayer2.";
const PATH: &str = "/org/mpris/MediaPlayer2";
const ROOT: &str = "org.mpris.MediaPlayer2";
const PLAYER: &str = "org.mpris.MediaPlayer2.Player";
const PROPS: &str = "org.freedesktop.DBus.Properties";
type Properties = HashMap<String, OwnedValue>;

#[derive(Default, Serialize, PartialEq)]
struct Track {
    title: String,
    artist: String,
    art: String,
}

#[derive(Default, Serialize)]
struct Player {
    owner: String,
    desktop: String,
    status: String,
    track: Track,
    #[serde(skip)]
    recent: u64,
}

fn string(map: &Properties, key: &str) -> String {
    map.get(key)
        .and_then(|v| <&str>::try_from(v).ok())
        .unwrap_or_default()
        .to_owned()
}

impl Player {
    async fn refresh(&mut self, conn: &Connection, serial: u64) -> zbus::Result<()> {
        let reply = conn
            .call_method(
                Some(self.owner.as_str()),
                PATH,
                Some(PROPS),
                "GetAll",
                &(PLAYER,),
            )
            .await?;
        let mut props: Properties = reply.body().deserialize()?;
        let status = string(&props, "PlaybackStatus");
        let mut meta = props
            .remove("Metadata")
            .and_then(|v| Properties::try_from(v).ok())
            .unwrap_or_default();
        let artist = meta
            .remove("xesam:artist")
            .and_then(|v| Vec::<String>::try_from(v).ok())
            .unwrap_or_default()
            .join(", ");
        let track = Track {
            title: string(&meta, "xesam:title"),
            artist,
            art: string(&meta, "mpris:artUrl"),
        };
        if status == "Playing" && (self.status != status || self.track != track) {
            self.recent = serial;
        }
        self.status = status;
        self.track = track;
        Ok(())
    }
}

async fn attach(conn: &Connection, owner: String, serial: u64) -> Player {
    let mut player = Player {
        owner,
        ..Default::default()
    };
    if let Ok(reply) = conn
        .call_method(
            Some(player.owner.as_str()),
            PATH,
            Some(PROPS),
            "Get",
            &(ROOT, "DesktopEntry"),
        )
        .await
        && let Ok(value) = reply.body().deserialize::<OwnedValue>()
    {
        player.desktop = String::try_from(value).unwrap_or_default();
    }
    let _ = player.refresh(conn, serial).await;
    player
}

async fn monitor() -> Result<(), Box<dyn std::error::Error>> {
    let conn = Builder::session()?
        .method_timeout(Duration::from_secs(2))
        .build()
        .await?;
    let names = MessageStream::for_match_rule(
        "type='signal',sender='org.freedesktop.DBus',interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0namespace='org.mpris.MediaPlayer2'",
        &conn, None).await?;
    let changes = MessageStream::for_match_rule(
        "type='signal',interface='org.freedesktop.DBus.Properties',member='PropertiesChanged',path='/org/mpris/MediaPlayer2',arg0='org.mpris.MediaPlayer2.Player'",
        &conn, None).await?;
    let mut events = stream::or(names, changes);
    let bus = DBusProxy::new(&conn).await?;
    let mut players = BTreeMap::new();
    for name in bus.list_names().await? {
        if name.starts_with(PREFIX)
            && let Ok(owner) = bus.get_name_owner(name.as_ref()).await
        {
            players.insert(name.to_string(), attach(&conn, owner.to_string(), 0).await);
        }
    }

    let mut last = String::new();
    let mut serial = 0;
    loop {
        let selected = players
            .values()
            .filter(|p| {
                !p.track.title.is_empty() && matches!(p.status.as_str(), "Playing" | "Paused")
            })
            .max_by_key(|p| (p.status == "Playing", p.recent));
        let line = serde_json::to_string(&selected)?;
        if line != last {
            let mut out = io::stdout().lock();
            writeln!(out, "{line}")?;
            out.flush()?;
            last = line;
        }
        let Some(event) = events.next().await else {
            return Ok(());
        };
        let event = event?;
        serial += 1;
        if event
            .header()
            .member()
            .is_some_and(|m| m == "NameOwnerChanged")
        {
            let (name, _, owner): (String, String, String) = event.body().deserialize()?;
            if !name.starts_with(PREFIX) {
                continue;
            }
            if owner.is_empty() {
                players.remove(&name);
            } else {
                players.insert(name, attach(&conn, owner, serial).await);
            }
        } else if let Some(sender) = event.header().sender() {
            let (_, changed, invalid): (String, Properties, Vec<String>) =
                event.body().deserialize()?;
            if changed
                .keys()
                .chain(&invalid)
                .any(|k| k == "Metadata" || k == "PlaybackStatus")
            {
                for player in players.values_mut().filter(|p| p.owner == sender.as_str()) {
                    let _ = player.refresh(&conn, serial).await;
                }
            }
        }
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    monitor().await
}
