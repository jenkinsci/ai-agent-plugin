package io.jenkins.plugins.aiagentjob;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import hudson.Launcher;
import hudson.model.AbstractBuild;
import hudson.model.BuildListener;
import hudson.model.FreeStyleBuild;
import hudson.model.FreeStyleProject;
import hudson.model.queue.QueueTaskFuture;
import hudson.security.csrf.DefaultCrumbIssuer;
import hudson.tasks.Builder;

import io.jenkins.plugins.aiagentjob.claudecode.ClaudeCodeAgentHandler;
import io.jenkins.plugins.aiagentjob.codex.CodexAgentHandler;

import net.sf.json.JSONArray;
import net.sf.json.JSONObject;

import org.htmlunit.html.HtmlElement;
import org.htmlunit.html.HtmlPage;
import org.htmlunit.html.HtmlScript;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.jvnet.hudson.test.JenkinsRule;
import org.jvnet.hudson.test.junit.jupiter.WithJenkins;

import java.io.File;
import java.io.InputStream;
import java.lang.reflect.Field;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Tests for {@link AiAgentRunAction} metadata, getters, and progressive event API. */
@WithJenkins
class AiAgentRunActionTest {

    private FreeStyleProject newProject(
            JenkinsRule jenkins, String name, java.util.function.Consumer<AiAgentBuilder> cfg)
            throws Exception {
        FreeStyleProject project = jenkins.createFreeStyleProject(name);
        AiAgentBuilder builder = new AiAgentBuilder();
        cfg.accept(builder);
        project.getBuildersList().add(builder);
        project.save();
        return project;
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void getOrCreate_returnsSameInstance(JenkinsRule jenkins) throws Exception {
        FreeStyleProject project =
                newProject(
                        jenkins,
                        "test-getorcreate",
                        b -> b.setCommandOverride("echo '{\"type\":\"system\"}'"));

        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);
        AiAgentRunAction first = build.getAction(AiAgentRunAction.class);
        AiAgentRunAction second = AiAgentRunAction.getOrCreate(build);
        assertNotNull(first);
        assertEquals(first, second, "getOrCreate should return existing action");
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void actionState_remainsUsableAfterJenkinsReload(JenkinsRule jenkins) throws Exception {
        FreeStyleProject project =
                newProject(
                        jenkins,
                        "test-reload",
                        b -> b.setCommandOverride("echo '{\"type\":\"system\"}'"));
        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);
        int buildNumber = build.getNumber();
        AiAgentRunAction initialAction = build.getAction(AiAgentRunAction.class);
        assertNotNull(initialAction);
        AiAgentRunAction.InvocationRecord legacyInvocation = initialAction.getInvocations().get(0);
        setField(legacyInvocation, "prompt", "legacy-sensitive-prompt");
        setField(legacyInvocation, "commandLine", "legacy-sensitive-command");
        build.save();
        File buildXml = new File(build.getRootDir(), "build.xml");
        assertTrue(Files.readString(buildXml.toPath()).contains("legacy-sensitive-prompt"));

        jenkins.jenkins.reload();

        FreeStyleProject reloadedProject =
                jenkins.jenkins.getItemByFullName("test-reload", FreeStyleProject.class);
        assertNotNull(reloadedProject);
        FreeStyleBuild reloadedBuild = reloadedProject.getBuildByNumber(buildNumber);
        assertNotNull(reloadedBuild);
        AiAgentRunAction action = reloadedBuild.getAction(AiAgentRunAction.class);
        assertNotNull(action);
        AiAgentRunAction.InvocationRecord scrubbedInvocation = action.getInvocations().get(0);
        assertEquals("", scrubbedInvocation.getPrompt());
        assertEquals("", scrubbedInvocation.getCommandLine());
        String scrubbedBuildXml = Files.readString(buildXml.toPath());
        assertFalse(scrubbedBuildXml.contains("legacy-sensitive-prompt"));
        assertFalse(scrubbedBuildXml.contains("legacy-sensitive-command"));

        int invocationId =
                action.markStarted("Codex", "continue", "gpt-5.5", "codex exec", false, false);

        assertEquals(2, invocationId);
        assertEquals(2, action.getInvocations().size());
        AiAgentRunAction.InvocationRecord invocation = action.getInvocations().get(1);
        assertEquals("", invocation.getPrompt());
        assertEquals("", invocation.getCommandLine());
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void actionProperties_afterCompletion(JenkinsRule jenkins) throws Exception {
        FreeStyleProject project =
                newProject(
                        jenkins,
                        "test-props",
                        b -> {
                            b.setAgent(new ClaudeCodeAgentHandler());
                            b.setModel("claude-opus-4");
                            b.setYoloMode(true);
                            b.setCommandOverride(
                                    "echo '{\"type\":\"result\",\"result\":\"done\"}'");
                        });

        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);
        AiAgentRunAction action = build.getAction(AiAgentRunAction.class);
        assertNotNull(action);

        assertEquals("Claude Code", action.getAgentType());
        assertEquals("claude-opus-4", action.getModel());
        assertTrue(action.isYoloMode());
        assertFalse(action.isApprovalsEnabled());
        assertEquals(Integer.valueOf(0), action.getExitCode());
        assertNotNull(action.getStartedAt());
        assertFalse(action.getStartedAt().isEmpty());
        assertNotNull(action.getCompletedAt());
        assertNotNull(action.getCommandLine());
        assertFalse(action.isLive());
        assertEquals("AI Agent Conversation", action.getDisplayName());
        assertEquals("ai-agent", action.getUrlName());
        assertNull(action.getIconFileName(), "No sidebar icon");
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void pendingApprovals_emptyAfterCompletion(JenkinsRule jenkins) throws Exception {
        FreeStyleProject project =
                newProject(
                        jenkins,
                        "test-approvals",
                        b -> b.setCommandOverride("echo '{\"type\":\"system\"}'"));

        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);
        AiAgentRunAction action = build.getAction(AiAgentRunAction.class);
        assertNotNull(action);
        assertTrue(action.getPendingApprovals().isEmpty());
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void progressiveEvents_returnsJsonWithEvents(JenkinsRule jenkins) throws Exception {
        String script = buildCatScript("claude-code-conversation.jsonl");
        FreeStyleProject project =
                newProject(jenkins, "test-progressive", b -> b.setCommandOverride(script));

        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);

        JenkinsRule.WebClient wc = jenkins.createWebClient();
        wc.getOptions().setThrowExceptionOnFailingStatusCode(false);

        String url = build.getUrl() + "ai-agent/progressiveEvents?start=0";
        org.htmlunit.Page page = wc.goTo(url, "application/json");
        String json = page.getWebResponse().getContentAsString();

        JSONObject result = JSONObject.fromObject(json);
        assertTrue(result.has("events"), "Should have events array");
        assertTrue(result.has("nextStart"), "Should have nextStart");
        assertTrue(result.has("live"), "Should have live field");

        JSONArray events = result.getJSONArray("events");
        assertTrue(events.size() > 0, "Should have at least one event");

        long nextStart = result.getLong("nextStart");
        assertTrue(nextStart > 0, "nextStart should be > 0");
        assertFalse(result.getBoolean("live"), "Build should not be live");
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void progressiveEvents_incrementalFetch(JenkinsRule jenkins) throws Exception {
        String script = buildCatScript("claude-code-conversation.jsonl");
        FreeStyleProject project =
                newProject(jenkins, "test-incremental", b -> b.setCommandOverride(script));

        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);

        JenkinsRule.WebClient wc = jenkins.createWebClient();
        wc.getOptions().setThrowExceptionOnFailingStatusCode(false);

        String url1 = build.getUrl() + "ai-agent/progressiveEvents?start=0";
        String json1 = wc.goTo(url1, "application/json").getWebResponse().getContentAsString();
        JSONObject result1 = JSONObject.fromObject(json1);
        long nextStart = result1.getLong("nextStart");
        int firstBatch = result1.getJSONArray("events").size();
        assertTrue(firstBatch > 0, "First batch should have events");

        String url2 = build.getUrl() + "ai-agent/progressiveEvents?start=" + nextStart;
        String json2 = wc.goTo(url2, "application/json").getWebResponse().getContentAsString();
        JSONObject result2 = JSONObject.fromObject(json2);
        assertEquals(
                0,
                result2.getJSONArray("events").size(),
                "Second fetch should return no new events");
        assertEquals(nextStart, result2.getLong("nextStart"), "nextStart should be unchanged");
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void rawEndpoint_rendersHtmlWithContent(JenkinsRule jenkins) throws Exception {
        FreeStyleProject project =
                newProject(
                        jenkins,
                        "test-raw",
                        b ->
                                b.setCommandOverride(
                                        "echo '{\"type\":\"system\",\"subtype\":\"init\"}'"));

        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);

        JenkinsRule.WebClient wc = jenkins.createWebClient();
        wc.getOptions().setJavaScriptEnabled(false);
        wc.getOptions().setCssEnabled(false);
        String url = build.getUrl() + "ai-agent/raw";
        org.htmlunit.Page page = wc.goTo(url);
        String content = page.getWebResponse().getContentAsString();
        assertTrue(content.contains("<pre"), "Raw page should render preformatted content");
        assertTrue(content.contains("type"), "Raw log should contain the event type");
        assertTrue(content.contains("system"), "Raw log should contain the event category");
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void events_emptyWhenLogContainsOnlyHiddenBookkeeping(JenkinsRule jenkins) throws Exception {
        FreeStyleProject project =
                newProject(
                        jenkins,
                        "test-no-log",
                        b -> b.setCommandOverride("echo '{\"type\":\"result\"}'"));

        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);
        AiAgentRunAction action = build.getAction(AiAgentRunAction.class);
        assertNotNull(action);

        java.io.File rawLog = action.getRawLogFile();
        assertTrue(rawLog.exists(), "Raw log should exist");

        List<AiAgentLogParser.EventView> events = action.getEvents();
        assertNotNull(events);
        assertTrue(events.isEmpty());
    }

    @Test
    void summaryJelly_usesExternalResourcesForCspCompliance() throws Exception {
        String jelly =
                readResource("/io/jenkins/plugins/aiagentjob/AiAgentRunAction/summary.jelly");
        assertTrue(
                jelly.contains("plugin/ai-agent/js/bundles/marked"),
                "summary.jelly should load marked from plugin webapp for markdown rendering");
        assertTrue(
                jelly.contains(
                        "<st:adjunct includes=\"io.jenkins.plugins.aiagentjob.AiAgentRunAction.summary_resources\""),
                "summary.jelly should load adjunct resources");
        assertFalse(jelly.contains("<style"), "summary.jelly should not contain inline style tags");
        assertFalse(
                jelly.contains(" style=")
                        || jelly.contains("style=\"")
                        || jelly.contains("style='"),
                "summary.jelly should not contain inline style attributes");
    }

    @Test
    void summaryResources_exist() {
        assertNotNull(
                getClass()
                        .getResource(
                                "/io/jenkins/plugins/aiagentjob/AiAgentRunAction/summary_resources.css"),
                "summary CSS resource should exist");
        assertNotNull(
                getClass()
                        .getResource(
                                "/io/jenkins/plugins/aiagentjob/AiAgentRunAction/summary_resources.js"),
                "summary JS resource should exist");
        assertNotNull(
                getClass()
                        .getResource(
                                "/io/jenkins/plugins/aiagentjob/AiAgentRunAction/conversation.jelly"),
                "conversation jelly resource should exist");
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void progressiveEvents_returnsCrumbWhenIssuerConfigured(JenkinsRule jenkins) throws Exception {
        jenkins.jenkins.setCrumbIssuer(new DefaultCrumbIssuer(true));

        FreeStyleProject project =
                newProject(
                        jenkins,
                        "test-progressive-crumb",
                        b ->
                                b.setCommandOverride(
                                        "echo '{\"type\":\"assistant\",\"message\":\"ok\"}'"));
        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);

        JenkinsRule.WebClient wc = jenkins.createWebClient();
        wc.getOptions().setThrowExceptionOnFailingStatusCode(false);

        String url = build.getUrl() + "ai-agent/progressiveEvents?start=0";
        String body = wc.goTo(url, "application/json").getWebResponse().getContentAsString();
        JSONObject json = JSONObject.fromObject(body);

        assertEquals(
                jenkins.jenkins.getCrumbIssuer().getCrumbRequestField(),
                json.getString("crumbRequestField"),
                "Crumb request field should be exposed to the live view");
        assertTrue(json.containsKey("crumb"), "Crumb value should be included");
        assertFalse(json.getString("crumb").isEmpty(), "Crumb value should not be empty");
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void conversationPage_hidesPromptAndShowsFullConversationLinkTarget(JenkinsRule jenkins)
            throws Exception {
        FreeStyleProject project =
                newProject(
                        jenkins,
                        "test-conversation-page",
                        b -> {
                            b.setPrompt("Explain this repository in detail");
                            b.setCommandOverride(
                                    "echo '{\"type\":\"assistant\",\"message\":\"hello\"}'");
                        });
        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);

        JenkinsRule.WebClient wc = jenkins.createWebClient();
        wc.getOptions().setJavaScriptEnabled(false);
        wc.getOptions().setCssEnabled(false);
        HtmlPage page = wc.goTo(build.getUrl() + "ai-agent/conversation?invocation=1");
        String text = page.asNormalizedText();

        assertTrue(text.contains("AI Agent Conversation #1"));
        assertFalse(text.contains("Explain this repository in detail"));
        assertTrue(text.contains("Raw Log"));
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void conversationPage_showsCompletedCodexCommandInputAndOutput(JenkinsRule jenkins)
            throws Exception {
        String script = buildCatScript("codex-conversation.jsonl");
        FreeStyleProject project =
                newProject(
                        jenkins,
                        "test-codex-command-details",
                        b -> {
                            b.setAgent(new CodexAgentHandler());
                            b.setCommandOverride(script);
                        });
        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);

        JenkinsRule.WebClient wc = jenkins.createWebClient();
        wc.getOptions().setJavaScriptEnabled(false);
        wc.getOptions().setCssEnabled(false);
        HtmlPage page = wc.goTo(build.getUrl() + "ai-agent/conversation?invocation=1");
        HtmlElement completedCommand =
                page.getFirstByXPath(
                        "//details[.//span[contains(@class, 'ai-badge-tool_result')]"
                                + " and .//div[contains(., 'Tests: 8 passed')]]");

        assertNotNull(completedCommand);
        List<HtmlElement> labels =
                completedCommand.getByXPath(".//div[contains(@class, 'ai-tool-section-label')]");
        List<HtmlElement> contents =
                completedCommand.getByXPath(".//div[contains(@class, 'ai-tool-section-content')]");
        assertEquals(
                List.of("Input", "Output"),
                labels.stream().map(HtmlElement::getTextContent).toList());
        assertEquals(2, contents.size());
        assertTrue(contents.get(0).getTextContent().contains("npm test -- --runInBand"));
        assertTrue(contents.get(1).getTextContent().contains("Tests: 8 passed"));
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void conversationPage_loadsMarkedBundleFromJenkinsContextPath(JenkinsRule jenkins)
            throws Exception {
        FreeStyleProject project =
                newProject(
                        jenkins,
                        "test-conversation-markdown-sanitizer",
                        b ->
                                b.setCommandOverride(
                                        "printf '%s\\n' '{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"[unsafe](javascript:alert(1))\"}]}}'"));
        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);

        JenkinsRule.WebClient wc = jenkins.createWebClient();
        wc.getOptions().setJavaScriptEnabled(false);
        HtmlPage page = wc.goTo(build.getUrl() + "ai-agent/conversation?invocation=1");

        HtmlScript markedScript =
                page.getFirstByXPath("//script[contains(@src, '/js/bundles/marked.umd.js')]");
        assertNotNull(markedScript, "Conversation page should include the Marked bundle");
        URL markedUrl = page.getFullyQualifiedUrl(markedScript.getSrcAttribute());
        assertTrue(
                markedUrl.getPath().startsWith(jenkins.getURL().getPath()),
                "Marked bundle URL should preserve the Jenkins context path");
        assertEquals(200, wc.getPage(markedUrl).getWebResponse().getStatusCode());
    }

    @Test
    void progressiveEvents_deduplicatesResultRepeatingStreamedAssistantAcrossPolls(
            JenkinsRule jenkins) throws Exception {
        FreeStyleProject project = jenkins.createFreeStyleProject("test-progressive-dedup");
        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);
        AiAgentRunAction action = AiAgentRunAction.getOrCreate(build);
        int invocationId = action.markStarted("Claude Code", "", "", "", false, false);
        File rawLog = action.getRawLogFile(invocationId);

        Files.write(
                rawLog.toPath(),
                List.of(
                        "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\","
                                + "\"delta\":{\"type\":\"text_delta\",\"text\":\"The answer is \"}}}",
                        "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\","
                                + "\"delta\":{\"type\":\"text_delta\",\"text\":\"42.\"}}}"),
                StandardCharsets.UTF_8);

        JenkinsRule.WebClient wc = jenkins.createWebClient();
        wc.getOptions().setThrowExceptionOnFailingStatusCode(false);

        String url1 =
                build.getUrl()
                        + "ai-agent/progressiveEvents?invocation="
                        + invocationId
                        + "&start=0";
        JSONObject first =
                JSONObject.fromObject(
                        wc.goTo(url1, "application/json").getWebResponse().getContentAsString());
        assertEquals(2, first.getJSONArray("events").size());
        long nextStart = first.getLong("nextStart");

        Files.write(
                rawLog.toPath(),
                List.of(
                        "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\","
                                + "\"delta\":{\"type\":\"text_delta\",\"text\":\"The answer is \"}}}",
                        "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\","
                                + "\"delta\":{\"type\":\"text_delta\",\"text\":\"42.\"}}}",
                        "{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,"
                                + "\"duration_ms\":500,\"result\":\"Summary: The answer is 42.\"}"),
                StandardCharsets.UTF_8);
        action.markCompleted(invocationId, 0);

        String url2 =
                build.getUrl()
                        + "ai-agent/progressiveEvents?invocation="
                        + invocationId
                        + "&start="
                        + nextStart;
        JSONObject second =
                JSONObject.fromObject(
                        wc.goTo(url2, "application/json").getWebResponse().getContentAsString());

        assertEquals(
                0,
                second.getJSONArray("events").size(),
                "Duplicate result repeating accumulated assistant deltas should be suppressed");
        assertFalse(second.getBoolean("live"));
        assertEquals(0, second.getInt("exitCode"));
        assertFalse(second.optString("completedAt", "").isEmpty());
    }

    @Test
    void progressiveEvents_keepsResultDifferentFromAssistantAcrossPolls(JenkinsRule jenkins)
            throws Exception {
        FreeStyleProject project =
                jenkins.createFreeStyleProject("test-progressive-distinct-result");
        FreeStyleBuild build = jenkins.buildAndAssertSuccess(project);
        AiAgentRunAction action = AiAgentRunAction.getOrCreate(build);
        int invocationId = action.markStarted("Claude Code", "", "", "", false, false);
        File rawLog = action.getRawLogFile(invocationId);

        Files.write(
                rawLog.toPath(),
                List.of(
                        "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\","
                                + "\"delta\":{\"type\":\"text_delta\",\"text\":\"Checking files.\"}}}"),
                StandardCharsets.UTF_8);

        JenkinsRule.WebClient wc = jenkins.createWebClient();
        wc.getOptions().setThrowExceptionOnFailingStatusCode(false);

        String url1 =
                build.getUrl()
                        + "ai-agent/progressiveEvents?invocation="
                        + invocationId
                        + "&start=0";
        JSONObject first =
                JSONObject.fromObject(
                        wc.goTo(url1, "application/json").getWebResponse().getContentAsString());
        long nextStart = first.getLong("nextStart");

        Files.write(
                rawLog.toPath(),
                List.of(
                        "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\","
                                + "\"delta\":{\"type\":\"text_delta\",\"text\":\"Checking files.\"}}}",
                        "{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,"
                                + "\"duration_ms\":500,\"result\":\"All checks passed.\"}"),
                StandardCharsets.UTF_8);
        action.markCompleted(invocationId, 0);

        String url2 =
                build.getUrl()
                        + "ai-agent/progressiveEvents?invocation="
                        + invocationId
                        + "&start="
                        + nextStart;
        JSONObject second =
                JSONObject.fromObject(
                        wc.goTo(url2, "application/json").getWebResponse().getContentAsString());

        JSONArray events = second.getJSONArray("events");
        assertEquals(1, events.size());
        assertEquals("result", events.getJSONObject(0).getString("category"));
        assertEquals("All checks passed.", events.getJSONObject(0).getString("content"));
    }

    @Test
    void liveBuildPages_exposeCompletionTargetsAndStayCspClean(JenkinsRule jenkins)
            throws Exception {
        BlockingBuilder.reset();
        FreeStyleProject project = jenkins.createFreeStyleProject("test-live-completion-targets");
        project.getBuildersList().add(new BlockingBuilder());

        QueueTaskFuture<FreeStyleBuild> future = project.scheduleBuild2(0);
        assertNotNull(future);
        FreeStyleBuild runningBuild = future.waitForStart();
        BlockingBuilder.awaitStart();

        try (JenkinsRule.WebClient wc = jenkins.createWebClient()) {
            wc.getOptions().setJavaScriptEnabled(false);
            wc.getOptions().setCssEnabled(false);

            HtmlPage summaryPage = wc.goTo(runningBuild.getUrl());
            assertNotNull(
                    summaryPage.getFirstByXPath(
                            "//*[contains(@class, 'ai-agent-summary-exit-badge')]"));
            assertNotNull(
                    summaryPage.getFirstByXPath("//*[contains(@class, 'ai-agent-live-badge')]"));
            assertNotNull(
                    summaryPage.getFirstByXPath(
                            "//*[contains(@class, 'ai-agent-completed-badge')]"));
            assertNotNull(
                    summaryPage.getFirstByXPath("//*[contains(@class, 'ai-agent-exit-badge')]"));

            HtmlPage conversationPage =
                    wc.goTo(runningBuild.getUrl() + "ai-agent/conversation?invocation=1");
            assertNotNull(
                    conversationPage.getFirstByXPath(
                            "//*[contains(@class, 'ai-agent-completed-badge')]"));
            assertNotNull(
                    conversationPage.getFirstByXPath(
                            "//*[contains(@class, 'ai-agent-exit-badge')]"));
        } finally {
            BlockingBuilder.release();
        }
        jenkins.assertBuildStatusSuccess(future.get(120, TimeUnit.SECONDS));
    }

    private static final class BlockingBuilder extends Builder {
        private static volatile CountDownLatch startedLatch;
        private static volatile CountDownLatch finishLatch;

        static void reset() {
            startedLatch = new CountDownLatch(1);
            finishLatch = new CountDownLatch(1);
        }

        static void awaitStart() throws InterruptedException {
            assertTrue(startedLatch.await(120, TimeUnit.SECONDS));
        }

        static void release() {
            CountDownLatch latch = finishLatch;
            if (latch != null) {
                latch.countDown();
            }
        }

        @Override
        public boolean perform(AbstractBuild<?, ?> build, Launcher launcher, BuildListener listener)
                throws InterruptedException, java.io.IOException {
            AiAgentRunAction action = AiAgentRunAction.getOrCreate(build);
            action.markStarted("Claude Code", "", "", "", false, false);
            startedLatch.countDown();
            assertTrue(finishLatch.await(120, TimeUnit.SECONDS));
            action.markCompleted(1, 0);
            return true;
        }
    }

    private String buildCatScript(String fixtureName) throws Exception {
        try (InputStream is = getClass().getResourceAsStream("fixtures/" + fixtureName)) {
            byte[] data = is.readAllBytes();
            File temp = File.createTempFile("fixture-", ".jsonl");
            temp.deleteOnExit();
            Files.write(temp.toPath(), data);
            return "cat " + temp.getAbsolutePath();
        }
    }

    private String readResource(String resourcePath) throws Exception {
        try (InputStream is = getClass().getResourceAsStream(resourcePath)) {
            assertNotNull(is, "Resource should exist: " + resourcePath);
            return new String(is.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private static void setField(Object target, String name, String value) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        field.set(target, value);
    }
}
