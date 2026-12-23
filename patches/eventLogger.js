patchService({
  patchName: "eventLogger",
  serviceName: "EpEventService",
  methodName: "broadcast",
  before(instance, args) {
    console.log("[eventLogger] broadcasting", args[0], args[1]);
  },
  after(instance, args) {
    console.log("[eventLogger] broadcasted", args[0], args[1]);
  }
});