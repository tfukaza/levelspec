export const presets = [
  {
    id: "suite", name: "Reception and windowed lounge",
    source: `<architecture version="1" id="tokyo-suite">
  <floor id="reception-west" indoors="true" theme="sculpted-white" points="0 0; 7 0; 7 10; 0 10"/>
  <floor id="reception-east" indoors="true" theme="sculpted-white" points="7 0; 14 0; 14 8.6; 7 8.6"/>
  <floor id="lounge-west" indoors="true" theme="graphic-pop" points="14 0; 19 0; 19 8.6; 14 8.6"/>
  <floor id="lounge-east" indoors="true" theme="graphic-pop" points="19 0; 24 0; 24 8.6; 19 8.6"/>
  <floor id="entry-apron" indoors="false" points="0 -1.8; 24 -1.8; 24 0; 0 0"/>
  <wall id="suite-partition" points="14 0; 14 8.6"/>
  <door id="main-entry" at="2.6 0" width="1.65"/>
  <door id="lounge-link" at="14 2.15" width="1.35"/>
  <door id="lounge-entry" at="22.0 0" width="1.25"/>
  <window id="lounge-picture-window" at="24 4.55" width="4.45"/>
</architecture>`,
  },
  {
    id: "compact", name: "Compact reception",
    source: `<architecture version="1" id="compact-reception">
  <floor id="front" indoors="true" theme="sculpted-white" points="0 0; 6.6 0; 6.6 3.8; 0 3.8"/>
  <floor id="waiting-wing" indoors="true" theme="sculpted-white" points="0 3.8; 4.8 3.8; 4.8 6.2; 0 6.2"/>
  <door id="entry" at="1.8 0" width="1.2"/>
</architecture>`,
  },
  {
    id: "lounge", name: "Corner lounge with glazing",
    source: `<architecture version="1" id="corner-lounge">
  <floor id="gallery" indoors="true" theme="graphic-pop" points="0 0; 13 0; 13 6.8; 0 6.8"/>
  <floor id="return" indoors="true" theme="graphic-pop" points="0 6.8; 7.2 6.8; 7.2 10; 0 10"/>
  <door id="entry" at="1.9 0" width="1.4"/>
  <door id="exit" at="13 1.7" width="1.2"/>
  <window id="west-glazing" at="0 6.05" width="5"/>
  <window id="recess-window" at="10.25 6.8" width="3.20"/>
</architecture>`,
  },
  {
    id: "glazed-gallery", name: "Three-sided glazed gallery",
    source: `<architecture version="1" id="glazed-gallery">
  <floor id="gallery" indoors="true" theme="graphic-pop" points="0 0; 12 0; 12 8; 0 8"/>
  <door id="entrance" at="7.15 0" width="1.55"/>
  <window id="west-window" at="0 2.05" width="2.25"/>
  <window id="north-west-window" at="3.15 8" width="3.50"/>
  <window id="north-east-window" at="8.85 8" width="3.50"/>
  <window id="east-window" at="12 4.10" width="4.35"/>
</architecture>`,
  },
  {
    id: "blue-glass", name: "Blue Glass meeting room",
    source: `<architecture version="1" id="blue-glass-meeting">
  <floor id="entry-bay" indoors="true" theme="blue-glass" points="0 0; 4.1 0; 4.1 6.25; 0 6.25"/>
  <floor id="conference-bay" indoors="true" theme="blue-glass" points="4.1 0; 10.8 0; 10.8 6.25; 4.1 6.25"/>
  <door id="meeting-entry" at="1.25 0" width="1.35"/>
  <door id="staff-entry" at="0 4.80" width="1.25"/>
  <window id="full-height-glazing" at="10.8 3.125" width="5.15"/>
</architecture>`,
  },
  {
    id: "media-display-lounge", name: "Media Display Lounge",
    source: `<architecture version="1" id="media-display">
  <floor id="media-booth" indoors="true" theme="media-display-lounge" points="0 0; 3.65 0; 3.65 7.4; 0 7.4"/>
  <floor id="display-bay" indoors="true" theme="media-display-lounge" points="3.65 0; 8.4 0; 8.4 7.4; 3.65 7.4"/>
  <door id="public-entry" at="4.15 0" width="1.25"/>
  <window id="side-window" at="0 2.95" width="1.55"/>
</architecture>`,
  },
  {
    id: "partition", name: "Partition study",
    source: `<architecture version="1" id="partition-study">
  <floor id="left-reception" indoors="true" theme="sculpted-white" points="0 0; 7.5 0; 7.5 7.5; 0 7.5"/>
  <floor id="right-reception" indoors="true" theme="sculpted-white" points="7.5 0; 15 0; 15 7.5; 7.5 7.5"/>
  <wall id="operable-partition" points="7.5 0; 7.5 7.5"/>
  <door id="entry" at="1.2 0" width="1.2"/>
  <door id="staff-link" at="7.5 1.75" width="1.2"/>
</architecture>`,
  },
];
