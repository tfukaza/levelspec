import { defineLighting } from "@superspec/lighting/v1";

export default defineLighting({
  "version": 1,
  "rig": "./graphic-pop.lighting.json",
  "effects": [
    "./graphic-pop.contact.lighting.ts",
    "@standard/effects/smooth-gi.lighting.ts"
  ],
  "volumes": [{"id":"commons-reflection","kind":"reflection","bounds":{"min":[-0.035,-0.04,-0.3],"max":[9.04,9.04,2.7]},"capture":[4.65,3.9,1.44],"blend":0.36}],
  "lineLights": [
    {"id":"tray-cove-entry-1","start":[1.74,0.9115,2.752],"end":[2.5075,0.9115,2.752],"aim":[0,0.53,0.8479976],"color":[1,0.985,0.965],"intensity":0.1842,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-entry-2","start":[2.5075,0.9115,2.752],"end":[3.275,0.9115,2.752],"aim":[0,0.53,0.8479976],"color":[1,0.985,0.965],"intensity":0.1842,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-entry-3","start":[3.275,0.9115,2.752],"end":[4.0425,0.9115,2.752],"aim":[0,0.53,0.8479976],"color":[1,0.985,0.965],"intensity":0.1842,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-entry-4","start":[4.0425,0.9115,2.752],"end":[4.81,0.9115,2.752],"aim":[0,0.53,0.8479976],"color":[1,0.985,0.965],"intensity":0.1842,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-workplace-side-1","start":[5.4385,1.54,2.752],"end":[5.4385,2.364,2.752],"aim":[-0.53,0,0.8479976],"color":[1,0.985,0.965],"intensity":0.19776,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-workplace-side-2","start":[5.4385,2.364,2.752],"end":[5.4385,3.188,2.752],"aim":[-0.53,0,0.8479976],"color":[1,0.985,0.965],"intensity":0.19776,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-workplace-side-3","start":[5.4385,3.188,2.752],"end":[5.4385,4.012,2.752],"aim":[-0.53,0,0.8479976],"color":[1,0.985,0.965],"intensity":0.19776,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-workplace-side-4","start":[5.4385,4.012,2.752],"end":[5.4385,4.836,2.752],"aim":[-0.53,0,0.8479976],"color":[1,0.985,0.965],"intensity":0.19776,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-workplace-side-5","start":[5.4385,4.836,2.752],"end":[5.4385,5.66,2.752],"aim":[-0.53,0,0.8479976],"color":[1,0.985,0.965],"intensity":0.19776,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-stair-side-1","start":[4.81,6.2885,2.752],"end":[4.0425,6.2885,2.752],"aim":[0,-0.53,0.8479976],"color":[1,0.985,0.965],"intensity":0.1842,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-stair-side-2","start":[4.0425,6.2885,2.752],"end":[3.275,6.2885,2.752],"aim":[0,-0.53,0.8479976],"color":[1,0.985,0.965],"intensity":0.1842,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-stair-side-3","start":[3.275,6.2885,2.752],"end":[2.5075,6.2885,2.752],"aim":[0,-0.53,0.8479976],"color":[1,0.985,0.965],"intensity":0.1842,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-stair-side-4","start":[2.5075,6.2885,2.752],"end":[1.74,6.2885,2.752],"aim":[0,-0.53,0.8479976],"color":[1,0.985,0.965],"intensity":0.1842,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-cabinet-side-1","start":[1.1115,5.66,2.752],"end":[1.1115,4.836,2.752],"aim":[0.53,0,0.8479976],"color":[1,0.985,0.965],"intensity":0.19776,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-cabinet-side-2","start":[1.1115,4.836,2.752],"end":[1.1115,4.012,2.752],"aim":[0.53,0,0.8479976],"color":[1,0.985,0.965],"intensity":0.19776,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-cabinet-side-3","start":[1.1115,4.012,2.752],"end":[1.1115,3.188,2.752],"aim":[0.53,0,0.8479976],"color":[1,0.985,0.965],"intensity":0.19776,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-cabinet-side-4","start":[1.1115,3.188,2.752],"end":[1.1115,2.364,2.752],"aim":[0.53,0,0.8479976],"color":[1,0.985,0.965],"intensity":0.19776,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-cabinet-side-5","start":[1.1115,2.364,2.752],"end":[1.1115,1.54,2.752],"aim":[0.53,0,0.8479976],"color":[1,0.985,0.965],"intensity":0.19776,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":6},
    {"id":"tray-cove-near-east-1","start":[4.81,0.9115,2.752],"end":[5.12425,0.995703,2.752],"aim":[-0.1371741,0.5119407,0.8479976],"color":[1,0.985,0.965],"intensity":0.0780805,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":4},
    {"id":"tray-cove-near-east-2","start":[5.12425,0.995703,2.752],"end":[5.354297,1.22575,2.752],"aim":[-0.3747666,0.3747666,0.8479976],"color":[1,0.985,0.965],"intensity":0.0780805,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":4},
    {"id":"tray-cove-near-east-3","start":[5.354297,1.22575,2.752],"end":[5.4385,1.54,2.752],"aim":[-0.5119407,0.1371741,0.8479976],"color":[1,0.985,0.965],"intensity":0.0780805,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":4},
    {"id":"tray-cove-far-east-1","start":[5.4385,5.66,2.752],"end":[5.354297,5.97425,2.752],"aim":[-0.5119407,-0.1371741,0.8479976],"color":[1,0.985,0.965],"intensity":0.0780805,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":4},
    {"id":"tray-cove-far-east-2","start":[5.354297,5.97425,2.752],"end":[5.12425,6.204297,2.752],"aim":[-0.3747666,-0.3747666,0.8479976],"color":[1,0.985,0.965],"intensity":0.0780805,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":4},
    {"id":"tray-cove-far-east-3","start":[5.12425,6.204297,2.752],"end":[4.81,6.2885,2.752],"aim":[-0.1371741,-0.5119407,0.8479976],"color":[1,0.985,0.965],"intensity":0.0780805,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":4},
    {"id":"tray-cove-far-west-1","start":[1.74,6.2885,2.752],"end":[1.42575,6.204297,2.752],"aim":[0.1371741,-0.5119407,0.8479976],"color":[1,0.985,0.965],"intensity":0.0780805,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":4},
    {"id":"tray-cove-far-west-2","start":[1.42575,6.204297,2.752],"end":[1.195703,5.97425,2.752],"aim":[0.3747666,-0.3747666,0.8479976],"color":[1,0.985,0.965],"intensity":0.0780805,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":4},
    {"id":"tray-cove-far-west-3","start":[1.195703,5.97425,2.752],"end":[1.1115,5.66,2.752],"aim":[0.5119407,-0.1371741,0.8479976],"color":[1,0.985,0.965],"intensity":0.0780805,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":4},
    {"id":"tray-cove-near-west-1","start":[1.1115,1.54,2.752],"end":[1.195703,1.22575,2.752],"aim":[0.5119407,0.1371741,0.8479976],"color":[1,0.985,0.965],"intensity":0.0780805,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":4},
    {"id":"tray-cove-near-west-2","start":[1.195703,1.22575,2.752],"end":[1.42575,0.995703,2.752],"aim":[0.3747666,0.3747666,0.8479976],"color":[1,0.985,0.965],"intensity":0.0780805,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":4},
    {"id":"tray-cove-near-west-3","start":[1.42575,0.995703,2.752],"end":[1.74,0.9115,2.752],"aim":[0.1371741,0.5119407,0.8479976],"color":[1,0.985,0.965],"intensity":0.0780805,"range":0.85,"innerAngle":0.48,"outerAngle":1.24,"samples":4}
  ]
});
